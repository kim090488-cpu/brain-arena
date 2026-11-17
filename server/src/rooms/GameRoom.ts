import { Room, Client, Delayed } from "colyseus";
import { BoardCell, GameState, PlayerState } from "../schema/GameState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { rollDice } from "../lib/random";
import { applyCellEffect, addScore, type CellEffect } from "../lib/cells";
import { persistGameEnd, type RankingEntry } from "../lib/persist";

type CreateOptions = {
  gameId: string;
};

type JoinOptions = {
  token: string;
};

type BoardLayoutCell = {
  index: number;
  type: string;
  subtype?: string;
};

const BOARD_SIZE = 24;
const TURN_SECONDS = 3;                // 기획서 2.2: 주사위 3초 제한
const START_PASS_BONUS = 100;          // 기획서 3.3
const MAX_ROUND_DEFAULT = 20;          // 기획서 2.1

/**
 * Phase 4 GameRoom.
 *   - 전원 입장 → startGameLoop()
 *   - 턴 흐름: in_turn(주사위 대기 3초) → dice/이동/칸 효과 → 다음 턴
 *   - maxRound 완주 시 영속화 + ended
 *
 * 추후 Phase에서:
 *   - 미니게임 칸은 현재 skip. Phase 5에서 미니게임 띄우고 결과 반영.
 *   - PvP/단체 칸도 Phase 6에서 구현.
 */
export class GameRoom extends Room<GameState> {
  state = new GameState();
  maxClients = 8;
  autoDispose = true;

  /** games.player_order (uuid[]) — 1라운드 턴 순서. */
  private playerOrder: string[] = [];

  /** 현재 턴 타이머. */
  private turnTimer?: Delayed;

  /** 게임 루프 중복 시작 방지. */
  private started = false;

  async onCreate(options: CreateOptions) {
    if (!options?.gameId) {
      throw new Error("gameId is required");
    }

    const sb = getServiceClient();
    const { data: game, error } = await sb
      .from("games")
      .select("id, room_id, mode, board_layout, player_order, started_at, ended_at")
      .eq("id", options.gameId)
      .maybeSingle();

    if (error) throw new Error(`load game failed: ${error.message}`);
    if (!game) throw new Error(`game ${options.gameId} not found`);
    if (game.ended_at) throw new Error(`game ${options.gameId} already ended`);

    this.state.gameId = game.id;
    this.state.roomId = game.room_id;
    this.state.mode = game.mode;
    this.state.phase = "waiting";
    this.state.round = 0;
    this.state.maxRound = MAX_ROUND_DEFAULT;

    const layout = (game.board_layout ?? []) as BoardLayoutCell[];
    for (const cell of layout) {
      const bc = new BoardCell();
      bc.index = cell.index;
      bc.type = cell.type;
      bc.subtype = cell.subtype ?? "";
      this.state.board.push(bc);
    }
    if (this.state.board.length !== BOARD_SIZE) {
      console.warn(
        `[game:${this.roomId}] board size ${this.state.board.length} != ${BOARD_SIZE}`,
      );
    }

    this.playerOrder = (game.player_order ?? []) as string[];
    this.setMetadata({ gameId: game.id, roomId: game.room_id });

    this.onMessage("ping", (client) => {
      client.send("pong", { ts: Date.now() });
    });

    this.onMessage("roll_dice", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      this.handleRollDice(userId, { auto: false });
    });

    console.log(
      `[game:${this.roomId}] created for gameId=${game.id} players=${this.playerOrder.length} cells=${this.state.board.length}`,
    );
  }

  async onAuth(_client: Client, options: JoinOptions): Promise<VerifiedUser> {
    if (!options?.token) {
      throw new Error("token is required");
    }
    return await verifySupabaseJwt(options.token);
  }

  async onJoin(client: Client, _options: JoinOptions, auth: VerifiedUser) {
    const idx = this.playerOrder.indexOf(auth.userId);
    if (idx === -1) {
      throw new Error("not a participant of this game");
    }

    client.userData = { userId: auth.userId };

    const existing = this.state.players.get(auth.userId);
    if (existing) {
      existing.connected = true;
      console.log(`[game:${this.roomId}] reconnect ${auth.userId}`);
      return;
    }

    const sb = getServiceClient();
    const { data: profile } = await sb
      .from("profiles")
      .select("username, avatar_url")
      .eq("id", auth.userId)
      .maybeSingle();

    const p = new PlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.position = 0;
    p.score = 0;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[game:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    // 전원 입장 → 게임 루프 시작
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startGameLoop();
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;

    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(`[game:${this.roomId}] leave ${userId} consented=${consented}`);

    if (consented) {
      // 의도적 퇴장은 자리는 유지하고 connected=false만 (게임 자체는 진행).
      // Phase 6에서 "연속 3턴 미입장 → 자동 포기" 처리 예정.
      return;
    }

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
      console.log(`[game:${this.roomId}] reconnected ${userId}`);
    } catch {
      console.log(`[game:${this.roomId}] reconnection timeout ${userId}`);
    }
  }

  onDispose() {
    this.clearTurnTimer();
    console.log(`[game:${this.roomId}] disposed gameId=${this.state.gameId}`);
  }

  // ------------------------------------------------------------
  // 턴 엔진
  // ------------------------------------------------------------

  private startGameLoop() {
    this.state.phase = "in_turn";
    this.state.round = 1;
    this.state.currentPlayerIdx = 0;
    console.log(`[game:${this.roomId}] game loop start`);
    this.startTurn();
  }

  private startTurn() {
    const userId = this.playerOrder[this.state.currentPlayerIdx];
    const player = this.state.players.get(userId);
    if (!player) {
      // 참가자 데이터 유실 — 다음 턴으로 넘김
      this.advanceTurn();
      return;
    }

    const now = Date.now();
    this.state.turnStartedAt = BigInt(now);
    this.state.turnDeadline = BigInt(now + TURN_SECONDS * 1000);

    this.broadcast("turn_started", {
      userId,
      nickname: player.nickname,
      round: this.state.round,
      deadline: now + TURN_SECONDS * 1000,
    });

    // 연결 안 된 플레이어도 턴은 돌아감 — 자동 roll
    if (!player.connected) {
      this.turnTimer = this.clock.setTimeout(() => {
        this.handleRollDice(userId, { auto: true });
      }, 500);
      return;
    }

    this.turnTimer = this.clock.setTimeout(() => {
      this.handleRollDice(userId, { auto: true });
    }, TURN_SECONDS * 1000);
  }

  private handleRollDice(userId: string, opt: { auto: boolean }) {
    if (this.state.phase !== "in_turn") return;

    const currentUserId = this.playerOrder[this.state.currentPlayerIdx];
    if (currentUserId !== userId) {
      // 내 턴 아님 — 무시
      return;
    }

    const player = this.state.players.get(userId);
    if (!player) return;

    // 1회만 처리
    this.clearTurnTimer();

    const dice = rollDice();
    const prev = player.position;
    const next = (prev + dice) % BOARD_SIZE;
    const passedStart = prev + dice >= BOARD_SIZE;
    player.position = next;

    this.broadcast("dice_rolled", {
      userId,
      nickname: player.nickname,
      dice,
      fromPos: prev,
      toPos: next,
      auto: opt.auto,
    });

    // 시작 칸 통과 보너스
    let passBonus = 0;
    if (passedStart) {
      addScore(player, START_PASS_BONUS);
      passBonus = START_PASS_BONUS;
    }

    const cell = this.state.board[next];
    const effect: CellEffect = cell
      ? applyCellEffect(player, cell, Array.from(this.state.players.values()))
      : { kind: "noop", delta: 0, message: "" };

    this.broadcast("cell_resolved", {
      userId,
      nickname: player.nickname,
      position: next,
      cellType: cell?.type ?? "unknown",
      cellSubtype: cell?.subtype ?? "",
      passBonus,
      effect,
      newScore: player.score,
    });

    // 짧은 간격 후 다음 턴 (이동/효과 애니메이션 시간)
    this.clock.setTimeout(() => this.advanceTurn(), 1500);
  }

  private advanceTurn() {
    const nextIdx = this.state.currentPlayerIdx + 1;
    if (nextIdx >= this.playerOrder.length) {
      // 라운드 종료
      this.state.currentPlayerIdx = 0;
      this.state.round += 1;
      if (this.state.round > this.state.maxRound) {
        void this.endGame();
        return;
      }
    } else {
      this.state.currentPlayerIdx = nextIdx;
    }
    this.startTurn();
  }

  private async endGame() {
    this.clearTurnTimer();
    this.state.phase = "ended";

    console.log(`[game:${this.roomId}] game ended, persisting…`);
    let rankings: RankingEntry[] = [];
    try {
      rankings = await persistGameEnd(this.state);
    } catch (e) {
      console.error(`[game:${this.roomId}] persist failed`, e);
    }

    this.broadcast("game_end", { rankings });

    // 15초 뒤 룸 자동 종료 (클라가 결과 받을 시간 확보)
    this.clock.setTimeout(() => {
      this.disconnect();
    }, 15_000);
  }

  // ------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------

  private clearTurnTimer() {
    this.turnTimer?.clear();
    this.turnTimer = undefined;
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}
