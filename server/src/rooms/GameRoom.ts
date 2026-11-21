import { randomUUID } from "node:crypto";
import { ArraySchema } from "@colyseus/schema";
import { Room, Client, Delayed } from "colyseus";
import { BoardCell, GameState, MinigameSession, PlayerState } from "../schema/GameState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { rollDice } from "../lib/random";
import { applyCellEffect, addScore, type CellEffect } from "../lib/cells";
import { persistGameEnd, type RankingEntry } from "../lib/persist";
import { isKnownMinigameType, getMinigameEngine } from "../minigames/registry";
import type { MinigameEngine, GradeResult } from "../minigames/types";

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
const POST_TURN_MS = 1500;             // 칸 효과 애니메이션 시간
const POST_MINIGAME_MS = 1800;         // 미니게임 결과 노출 시간

/**
 * 진행 중인 미니게임의 서버 전용 런타임. problem/answer는 절대 state에 안 올림.
 */
type MinigameRuntime = {
  sessionId: string;
  engine: MinigameEngine;
  problem: unknown;
  answer: unknown;
  startedAt: number;
  deadline: number;
  participants: string[];
  submissions: Map<string, { submitted: unknown; elapsedMs: number; grade: GradeResult }>;
  triggeringPlayerId: string;
};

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

  /** 현재 미니게임 타임아웃 타이머. */
  private minigameTimer?: Delayed;

  /** 현재 미니게임 런타임(problem/answer 포함, state 바깥). */
  private minigame?: MinigameRuntime;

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

    this.onMessage("minigame_answer", (client, payload: { answer: unknown }) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      this.handleMinigameAnswer(userId, payload?.answer);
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
    this.clearMinigameTimer();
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
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + TURN_SECONDS * 1000;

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

    // 미니게임 칸이면 바로 미니게임 시작 (advanceTurn은 finishMinigame이 호출).
    if (effect.kind === "minigame_start" && effect.minigameType) {
      this.clock.setTimeout(() => {
        this.startMinigame(effect.minigameType!, userId);
      }, 600);
      return;
    }

    // 그 외 칸은 짧은 간격 후 다음 턴 (이동/효과 애니메이션 시간)
    this.clock.setTimeout(() => this.advanceTurn(), POST_TURN_MS);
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
  // 미니게임
  // ------------------------------------------------------------

  /**
   * 단독 미니게임 시작 (PvP/단체는 Phase 6). triggeringPlayerId만 참가자.
   * phase를 "in_minigame"으로 전환하고 activeMinigame 세팅, minigame_started broadcast.
   */
  private startMinigame(type: string, triggeringPlayerId: string) {
    if (this.state.phase !== "in_turn") {
      console.warn(`[game:${this.roomId}] startMinigame ignored, phase=${this.state.phase}`);
      return;
    }
    if (!isKnownMinigameType(type)) {
      console.warn(`[game:${this.roomId}] unknown minigame type: ${type}, skipping`);
      this.clock.setTimeout(() => this.advanceTurn(), POST_TURN_MS);
      return;
    }

    const engine = getMinigameEngine(type);
    const { problem, answer } = engine.generate();
    const now = Date.now();
    const deadline = now + engine.totalMs;
    const sessionId = randomUUID();

    this.minigame = {
      sessionId,
      engine,
      problem,
      answer,
      startedAt: now,
      deadline,
      participants: [triggeringPlayerId],
      submissions: new Map(),
      triggeringPlayerId,
    };

    const session = new MinigameSession();
    session.id = sessionId;
    session.type = type;
    session.startedAt = now;
    session.deadline = deadline;
    session.participants = new ArraySchema<string>(triggeringPlayerId);
    this.state.activeMinigame = session;
    this.state.phase = "in_minigame";

    this.broadcast("minigame_started", {
      sessionId,
      type,
      problem,
      participants: [triggeringPlayerId],
      startedAt: now,
      deadline,
      totalMs: engine.totalMs,
    });

    this.minigameTimer = this.clock.setTimeout(() => {
      this.finishMinigame("timeout");
    }, engine.totalMs);

    console.log(`[game:${this.roomId}] minigame start type=${type} sid=${sessionId} player=${triggeringPlayerId}`);
  }

  private handleMinigameAnswer(userId: string, submitted: unknown) {
    if (this.state.phase !== "in_minigame" || !this.minigame) return;
    const mg = this.minigame;
    if (!mg.participants.includes(userId)) return;
    if (mg.submissions.has(userId)) return;  // 중복 제출 무시

    const now = Date.now();
    const elapsedMs = Math.max(0, Math.min(now - mg.startedAt, mg.engine.totalMs));
    const grade = mg.engine.grade(mg.answer, submitted, elapsedMs);
    mg.submissions.set(userId, { submitted, elapsedMs, grade });

    // 전원 제출 완료 시 즉시 종료
    if (mg.submissions.size >= mg.participants.length) {
      this.finishMinigame("all_submitted");
    }
  }

  private finishMinigame(cause: "timeout" | "all_submitted") {
    const mg = this.minigame;
    if (!mg) return;
    this.clearMinigameTimer();

    const results = mg.participants.map((uid) => {
      const sub = mg.submissions.get(uid);
      const player = this.state.players.get(uid);
      const nickname = player?.nickname ?? uid.slice(0, 6);

      if (sub) {
        if (sub.grade.score > 0) addScore(player!, sub.grade.score);
        return {
          userId: uid,
          nickname,
          submitted: sub.submitted,
          elapsedMs: sub.elapsedMs,
          correct: sub.grade.correct,
          score: sub.grade.score,
          detail: sub.grade.detail ?? "",
          newScore: player?.score ?? 0,
        };
      }
      // 미제출자: timeout 채점
      const grade = mg.engine.grade(mg.answer, null, mg.engine.totalMs);
      if (grade.score > 0 && player) addScore(player, grade.score);
      return {
        userId: uid,
        nickname,
        submitted: null,
        elapsedMs: mg.engine.totalMs,
        correct: grade.correct,
        score: grade.score,
        detail: grade.detail ?? "타임아웃",
        newScore: player?.score ?? 0,
      };
    });

    this.broadcast("minigame_result", {
      sessionId: mg.sessionId,
      type: mg.engine.type,
      cause,
      correctAnswer: mg.answer,
      results,
    });

    console.log(`[game:${this.roomId}] minigame end sid=${mg.sessionId} cause=${cause}`);

    this.minigame = undefined;
    this.state.activeMinigame = undefined;
    this.state.phase = "in_turn";

    this.clock.setTimeout(() => this.advanceTurn(), POST_MINIGAME_MS);
  }

  // ------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------

  private clearTurnTimer() {
    this.turnTimer?.clear();
    this.turnTimer = undefined;
  }

  private clearMinigameTimer() {
    this.minigameTimer?.clear();
    this.minigameTimer = undefined;
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}
