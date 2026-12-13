import { Client, Delayed, Room } from "colyseus";
import {
  WallGoPieceState,
  WallGoPlayerState,
  WallGoState,
  WallGoWallState,
} from "./schema/WallGoState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import {
  MOVE_SPEC,
  cellKey,
  inBounds,
  wallKey,
  type MoveSpec,
  type Orient,
  type PieceKind,
  type WallKey,
} from "./rules/board";
import { pickRandomReachable, pieceCanMove, reachableCells } from "./rules/moves";
import { canPlaceWall, pickRandomWall } from "./rules/walls";
import { computeRegions, isTerminal, scoreRegions } from "./rules/territory";

type CreateOptions = {
  gameId: string;
};

type JoinOptions = {
  token: string;
};

const BOARD_SIZE = 7;
/**
 * 플레이어당 배치 순서 = 말 종류 매핑.
 *   index 0 → circle(8방향 1칸)
 *   index 1 → square(상하좌우 2칸)
 * 길이가 곧 플레이어당 말 수(2).
 */
const PIECE_KIND_BY_SETUP_ORDER: ReadonlyArray<PieceKind> = ["circle", "square"];
const PIECES_PER_PLAYER = PIECE_KIND_BY_SETUP_ORDER.length;
const TURN_SECONDS = 30;

const COLOR_COUNT = 4;

type Rankings = Array<{
  userId: string;
  nickname: string;
  score: number;
  wallsPlaced: number;
  sessionIndex: number;
  rank: number;
}>;

/**
 * 벽바둑 룸. 셋업 → 플레이(이동+벽) → 종료.
 *
 * 설계 노트:
 *   - 벽은 state의 ArraySchema<WallGoWallState>로만 노출하고, 서버 메모리에는
 *     Set<WallKey>를 병행 보관해 O(1) 조회. 재구성이 필요한 지점(종료 판정 등)에서는
 *     state → set로 리빌드하지 않고 private set을 직접 사용.
 *   - 말 소유 매핑은 매 턴 종료 시 Map으로 재구성(7×7 보드, 비용 무시 가능).
 *   - 비정상 이탈로 전원 접속이 끊기면 onDispose에서 abandoned 처리.
 */
export class WallGoGameRoom extends Room<WallGoState> {
  state = new WallGoState();
  maxClients = COLOR_COUNT;
  autoDispose = true;

  private playerOrder: string[] = [];
  private wallsSet = new Set<WallKey>();
  private turnTimer?: Delayed;
  private started = false;
  /** game_sessions.ended_at과 별도로, persistEnd 중복 실행 방지용. */
  private finalized = false;
  /** wallgo_moves INSERT용 통합 카운터(셋업+플레이 모두 포함, DB 정렬용). */
  private dbTurnCounter = 0;

  async onCreate(options: CreateOptions) {
    if (!options?.gameId) throw new Error("gameId is required");

    const sb = getServiceClient();
    const { data: session, error } = await sb
      .from("game_sessions")
      .select("id, room_id, game_type, player_order, started_at, ended_at")
      .eq("id", options.gameId)
      .maybeSingle();

    if (error) throw new Error(`load session failed: ${error.message}`);
    if (!session) throw new Error(`session ${options.gameId} not found`);
    if (session.ended_at) throw new Error(`session ${options.gameId} already ended`);
    if (session.game_type !== "wallgo_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.boardSize = BOARD_SIZE;
    this.state.piecesPerPlayer = PIECES_PER_PLAYER;
    this.state.turnSeconds = TURN_SECONDS;

    this.playerOrder = (session.player_order ?? []) as string[];
    this.state.expectedPlayers = this.playerOrder.length;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    // wallgo_games upsert (중복 룸 레이스 가드)
    //   move_range는 말 종류별로 달라서 더 이상 전역 값이 아니다. 하위호환을 위해
    //   가장 긴 range(사각형=2)로 기록만 해둔다. variant에 kind별 사양을 넣는다.
    const { error: wgErr } = await sb.from("wallgo_games").insert({
      session_id: session.id,
      board_size: BOARD_SIZE,
      max_players: this.playerOrder.length,
      pieces_per_player: PIECES_PER_PLAYER,
      move_range: 2,
      turn_seconds: TURN_SECONDS,
      tie_break: "fewer_walls",
      area_rule: "own_only",
      variant: {
        piece_setup_order: PIECE_KIND_BY_SETUP_ORDER,
        kinds: {
          circle: { dirs: "8way", range: 1 },
          square: { dirs: "ortho", range: 2 },
        },
      },
    });
    if (wgErr) {
      if (wgErr.code === "23505") {
        // 다른 룸이 먼저 생성됨 → 폐기, 클라이언트는 재시도로 그 룸에 join.
        console.warn(
          `[wallgo:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[wallgo:${this.roomId}] wallgo_games insert failed:`, wgErr.message);
    }

    this.onMessage("ping", (client) => client.send("pong", { ts: Date.now() }));
    this.onMessage("place", (client, payload) => this.handlePlace(client, payload));
    this.onMessage("move", (client, payload) => this.handleMove(client, payload));
    this.onMessage("wall", (client, payload) => this.handleWall(client, payload));
    this.onMessage("skip", (client, payload) => this.handleSkip(client, payload));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(`[wallgo:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    // 봇 자동 참가 (player_order 중 is_bot 유저)
    await this.autoJoinBots();

    console.log(
      `[wallgo:${this.roomId}] created session=${session.id} players=${this.playerOrder.length}`,
    );
  }

  /**
   * player_order 에 있는 봇 user_id 들을 state.players 에 등록.
   * 봇은 Colyseus client 없이 서버 자체적으로 "접속 완료" 상태로 둠.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const p = new WallGoPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      this.state.players.set(botId, p);
      console.log(
        `[wallgo:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startSetup();
    }
  }

  /** 현재 턴 유저가 봇이면 사고 시간 후 자동 액션 수행. */
  private scheduleBotIfTurn() {
    if (this.state.phase !== "setup" && this.state.phase !== "playing") return;
    const uid = this.playerOrder[this.state.currentPlayerIndex];
    if (!uid || !isBotUserId(uid)) return;
    const snapshotPhase = this.state.phase;
    const snapshotSetupIdx = this.state.setupIndex;
    const snapshotTurnIdx = this.state.turnIndex;
    const snapshotPlayer = this.state.currentPlayerIndex;
    this.clock.setTimeout(() => {
      // 상태가 바뀌었다면 무시.
      if (this.state.phase !== snapshotPhase) return;
      if (this.state.currentPlayerIndex !== snapshotPlayer) return;
      if (snapshotPhase === "setup" && this.state.setupIndex !== snapshotSetupIdx) return;
      if (snapshotPhase === "playing" && this.state.turnIndex !== snapshotTurnIdx) return;
      this.performBotTurn();
    }, botThinkDelay());
  }

  /** 봇 턴 액션: 셋업이면 랜덤 배치 + advance, 플레이면 스마트 이동 + 스마트 벽 + advance. */
  private performBotTurn() {
    if (this.state.phase === "setup") {
      this.autoPlaceRandom();
      this.scheduleBotIfTurn();
      return;
    }
    if (this.state.phase !== "playing") return;

    if (!this.state.movedThisTurn) {
      const did = this.botPickMove();
      if (!did) {
        // smart 이동이 불가하면 폴백으로 랜덤.
        const didRand = this.autoMoveRandom();
        if (!didRand) this.state.movedThisTurn = true;
      }
    }
    this.botPickAndPlaceWall();
    this.advancePlayTurn();
    this.scheduleBotIfTurn();
  }

  /**
   * 봇 전용 이동 선택.
   * 각 (내 말, 도달 가능 셀) 조합을 시뮬레이션하여 territory score 를 계산하고
   * 자기 영역 점수를 최대화하는 (자기 영역 +1, 적 영역 -0.5) 수를 선택.
   */
  private botPickMove(): boolean {
    const idx = this.state.currentPlayerIndex;
    const myPieces = this.state.pieces.filter(
      (p) => p.playerIndex === idx && p.r >= 0 && p.c >= 0,
    );
    if (myPieces.length === 0) return false;

    let bestScore = Number.NEGATIVE_INFINITY;
    let best: { piece: WallGoPieceState; to: { r: number; c: number } } | null = null;

    for (const piece of myPieces) {
      const occupied = this.occupiedSetExcluding(piece.id);
      const reach = reachableCells(
        this.state.boardSize,
        this.wallsSet,
        occupied,
        { r: piece.r, c: piece.c },
        this.specOf(piece.kind),
      );
      for (const to of reach) {
        const score = this.simulateMoveScore(piece, to);
        if (score > bestScore) {
          bestScore = score;
          best = { piece, to };
        }
      }
    }
    if (!best) return false;

    const { piece, to } = best;
    const userId = this.playerOrder[idx];
    this.state.lastFromR = piece.r;
    this.state.lastFromC = piece.c;
    piece.r = to.r;
    piece.c = to.c;
    this.state.lastToR = to.r;
    this.state.lastToC = to.c;
    this.state.movedThisTurn = true;
    void this.logMove(userId, "move", {
      piece_id: piece.id,
      kind: piece.kind,
      from: [this.state.lastFromR, this.state.lastFromC],
      to: [to.r, to.c],
      auto: true,
      bot: true,
    });
    return true;
  }

  /**
   * 말을 to 로 옮긴 가상의 상태에서 territory heuristic 점수.
   * 자기 영역 +1 per cell, 혼합 영역 중 적이 유일 소유자인 영역 -0.5 per cell.
   */
  private simulateMoveScore(piece: WallGoPieceState, to: { r: number; c: number }): number {
    const myIdx = piece.playerIndex;
    // 가상 piecesAtCell 구성: 이 말만 to 로 옮기고 나머지는 그대로.
    const m = new Map<string, number>();
    for (const p of this.state.pieces) {
      if (p.r < 0 || p.c < 0) continue;
      if (p.id === piece.id) continue;
      m.set(cellKey(p.r, p.c), p.playerIndex);
    }
    m.set(cellKey(to.r, to.c), myIdx);
    const regions = computeRegions(this.state.boardSize, this.wallsSet, m);
    let score = 0;
    for (const r of regions) {
      if (r.owners.size !== 1) continue;
      const [owner] = r.owners;
      if (owner === myIdx) score += r.cells.length;
      else score -= 0.5 * r.cells.length;
    }
    return score;
  }

  /** regions 중 idx 가 유일 소유자인 영역의 cell 합. */
  private scoreForIndex(
    regions: ReadonlyArray<{ cells: { r: number; c: number }[]; owners: Set<number> }>,
    idx: number,
  ): number {
    let s = 0;
    for (const r of regions) {
      if (r.owners.size !== 1) continue;
      const [owner] = r.owners;
      if (owner === idx) s += r.cells.length;
    }
    return s;
  }

  /** regions 중 idx 가 아닌 모든 다른 플레이어의 단색 영역 최고 점수. */
  private maxOtherScore(
    regions: ReadonlyArray<{ cells: { r: number; c: number }[]; owners: Set<number> }>,
    idx: number,
  ): number {
    const map = new Map<number, number>();
    for (const r of regions) {
      if (r.owners.size !== 1) continue;
      const [owner] = r.owners;
      if (owner === idx) continue;
      map.set(owner, (map.get(owner) ?? 0) + r.cells.length);
    }
    let max = 0;
    for (const v of map.values()) if (v > max) max = v;
    return max;
  }

  /**
   * 봇 전용 벽 설치 — territory delta 최대화.
   *   1) 자기 말 주변 4방향 경계를 우선 후보로.
   *   2) 각 후보 벽을 가상으로 쳤을 때 computeRegions → 자기 단색 영역 cells 합이 최대화되는 벽 선택.
   *      (혼합 영역을 분리해 적을 자르는 벽도 자동으로 선호됨)
   *   3) 후보가 없으면 보드 전체 랜덤 폴백.
   */
  private botPickAndPlaceWall() {
    const idx = this.state.currentPlayerIndex;
    const size = this.state.boardSize;
    const myPieces = this.state.pieces.filter(
      (p) => p.playerIndex === idx && p.r >= 0 && p.c >= 0,
    );

    const candidates: Array<{ orient: Orient; r: number; c: number }> = [];
    for (const piece of myPieces) {
      const { r, c } = piece;
      if (r > 0) candidates.push({ orient: "h", r: r - 1, c });               // 위
      if (r < size - 1) candidates.push({ orient: "h", r, c });               // 아래
      if (c > 0) candidates.push({ orient: "v", r, c: c - 1 });               // 왼쪽
      if (c < size - 1) candidates.push({ orient: "v", r, c });               // 오른쪽
    }

    // 유효 후보 + 중복 제거
    const seen = new Set<string>();
    const valid: Array<{ orient: Orient; r: number; c: number }> = [];
    for (const w of candidates) {
      const key = `${w.orient}:${w.r}:${w.c}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!canPlaceWall(size, this.wallsSet, w.orient, w.r, w.c)) continue;
      valid.push(w);
    }

    const pieceMap = this.piecesAtCellMap();
    const baseScore = this.scoreForIndex(
      computeRegions(size, this.wallsSet, pieceMap),
      idx,
    );

    let picked: { orient: Orient; r: number; c: number } | null = null;
    let bestDelta = Number.NEGATIVE_INFINITY;
    for (const w of valid) {
      const tryWalls = new Set(this.wallsSet);
      tryWalls.add(wallKey(w.orient, w.r, w.c));
      const regions = computeRegions(size, tryWalls, pieceMap);
      const myScore = this.scoreForIndex(regions, idx);
      const oppMax = this.maxOtherScore(regions, idx);
      // 자기 영역 변화 - 상대 최고 영역 가중치 (상대를 자르는 벽 선호).
      const delta = myScore - baseScore - 0.5 * oppMax;
      if (delta > bestDelta) {
        bestDelta = delta;
        picked = w;
      }
    }

    if (!picked) picked = pickRandomWall(size, this.wallsSet);
    if (!picked) return;

    this.placeWall(picked.orient, picked.r, picked.c, idx);
    const player = this.state.players.get(this.playerOrder[idx]);
    if (player) player.wallsPlaced += 1;
    const userId = this.playerOrder[idx];
    void this.logMove(userId, "wall", {
      orient: picked.orient,
      r: picked.r,
      c: picked.c,
    });
  }

  async onAuth(_client: Client, options: JoinOptions): Promise<VerifiedUser> {
    if (!options?.token) throw new Error("token is required");
    return await verifySupabaseJwt(options.token);
  }

  async onJoin(client: Client, _options: JoinOptions, auth: VerifiedUser) {
    const idx = this.playerOrder.indexOf(auth.userId);
    if (idx === -1) throw new Error("not a participant of this session");

    client.userData = { userId: auth.userId };

    const existing = this.state.players.get(auth.userId);
    if (existing) {
      existing.connected = true;
      return;
    }

    const sb = getServiceClient();
    const { data: profile } = await sb
      .from("profiles")
      .select("username, avatar_url")
      .eq("id", auth.userId)
      .maybeSingle();

    const p = new WallGoPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[wallgo:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startSetup();
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(
      `[wallgo:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[wallgo:${this.roomId}] reconnection timeout ${p.nickname}`);
      // 턴 타이머는 계속 돌고, 이 플레이어의 턴이면 자동 랜덤 액션 수행됨.
    }
  }

  onDispose() {
    this.clearTurnTimer();
    console.log(`[wallgo:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[wallgo:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[wallgo:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 흐름
  // ------------------------------------------------------------

  private startSetup() {
    this.state.phase = "setup";
    this.state.setupIndex = 0;
    this.state.currentPlayerIndex = this.setupPlayerIndex(0);
    this.armTurnTimer();
    this.broadcastTurn("setup_started");
    console.log(`[wallgo:${this.roomId}] setup started`);
    this.scheduleBotIfTurn();
  }

  /**
   * 셋업 순서: setupIndex를 piecesPerPlayer개씩 돌면 모든 플레이어가 1개씩 배치하는 라운드.
   *   예) 2명/2말 → index 0=P0, 1=P1, 2=P0, 3=P1.
   *       3명/2말 → 0=P0, 1=P1, 2=P2, 3=P0, 4=P1, 5=P2.
   */
  private setupPlayerIndex(setupIdx: number): number {
    const n = this.playerOrder.length;
    return setupIdx % n;
  }

  private startPlaying() {
    this.state.phase = "playing";
    this.state.currentPlayerIndex = 0;
    this.state.turnIndex = 0;
    this.state.movedThisTurn = false;
    this.state.lastFromR = -1;
    this.state.lastFromC = -1;
    this.state.lastToR = -1;
    this.state.lastToC = -1;
    this.armTurnTimer();
    this.broadcastTurn("play_started");
    console.log(`[wallgo:${this.roomId}] play started`);
    this.scheduleBotIfTurn();
  }

  /** 턴/셋업 이후 호출. 종료 체크 후 다음 액션으로 진행하거나 endGame. */
  private advancePlayTurn() {
    this.state.movedThisTurn = false;
    this.state.lastFromR = -1;
    this.state.lastFromC = -1;
    this.state.lastToR = -1;
    this.state.lastToC = -1;

    if (this.checkTerminal()) {
      void this.endGame("terminal");
      return;
    }

    const n = this.playerOrder.length;
    this.state.currentPlayerIndex = (this.state.currentPlayerIndex + 1) % n;
    this.state.turnIndex += 1;
    this.armTurnTimer();
    this.broadcastTurn("turn_started");
    this.scheduleBotIfTurn();
  }

  private advanceSetup() {
    this.state.setupIndex += 1;
    const total = this.playerOrder.length * this.state.piecesPerPlayer;
    if (this.state.setupIndex >= total) {
      this.startPlaying();
      return;
    }
    this.state.currentPlayerIndex = this.setupPlayerIndex(this.state.setupIndex);
    this.armTurnTimer();
    this.broadcastTurn("setup_turn");
    this.scheduleBotIfTurn();
  }

  private armTurnTimer() {
    this.clearTurnTimer();
    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + TURN_SECONDS * 1000;
    this.turnTimer = this.clock.setTimeout(() => {
      this.handleTurnTimeout();
    }, TURN_SECONDS * 1000);
  }

  private clearTurnTimer() {
    this.turnTimer?.clear();
    this.turnTimer = undefined;
  }

  private handleTurnTimeout() {
    if (this.state.phase === "setup") {
      this.autoPlaceRandom();
      return;
    }
    if (this.state.phase !== "playing") return;

    // 이번 턴에 이동/벽 미완료 — 서버가 대신 처리하고 턴 넘김.
    if (!this.state.movedThisTurn) {
      const did = this.autoMoveRandom();
      if (!did) {
        // 이동 불가 → 벽 설치 단계로 이동(= movedThisTurn=true로 설정만)
        this.state.movedThisTurn = true;
      }
    }
    // 벽 단계
    this.autoWallRandom();
    this.advancePlayTurn();
  }

  // ------------------------------------------------------------
  // 메시지 핸들러
  // ------------------------------------------------------------

  private handlePlace(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "setup") {
      client.send("action_rejected", { reason: "지금은 배치 단계가 아닙니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player || player.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return;
    }
    const parsed = parsePoint(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 좌표" });
      return;
    }
    if (!inBounds(this.state.boardSize, parsed.r, parsed.c)) {
      client.send("action_rejected", { reason: "보드 밖" });
      return;
    }
    // 이미 다른 말이 있으면 불가
    for (const p of this.state.pieces) {
      if (p.r === parsed.r && p.c === parsed.c) {
        client.send("action_rejected", { reason: "이미 말이 놓인 칸" });
        return;
      }
    }

    const myCount = this.countPiecesOf(player.sessionIndex);
    const kind = PIECE_KIND_BY_SETUP_ORDER[myCount] ?? "circle";
    const piece = new WallGoPieceState();
    piece.playerIndex = player.sessionIndex;
    piece.r = parsed.r;
    piece.c = parsed.c;
    piece.kind = kind;
    piece.id = `p${player.sessionIndex}_${myCount}`;
    this.state.pieces.push(piece);

    this.state.lastFromR = parsed.r;
    this.state.lastFromC = parsed.c;
    this.state.lastToR = parsed.r;
    this.state.lastToC = parsed.c;

    void this.logMove(userId, "place", {
      piece_id: piece.id,
      kind,
      at: [parsed.r, parsed.c],
    });

    this.advanceSetup();
  }

  private handleMove(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("action_rejected", { reason: "플레이 단계가 아닙니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player || player.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return;
    }
    if (this.state.movedThisTurn) {
      client.send("action_rejected", { reason: "이번 턴 이동은 이미 끝났습니다." });
      return;
    }
    const parsed = parseMovePayload(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 이동 요청" });
      return;
    }
    const piece = this.pieceById(parsed.pieceId);
    if (!piece) {
      client.send("action_rejected", { reason: "말이 존재하지 않음" });
      return;
    }
    if (piece.playerIndex !== player.sessionIndex) {
      client.send("action_rejected", { reason: "자신의 말이 아닙니다." });
      return;
    }
    const to = parsed.to;
    if (!inBounds(this.state.boardSize, to.r, to.c)) {
      client.send("action_rejected", { reason: "보드 밖" });
      return;
    }
    const occupied = this.occupiedSetExcluding(parsed.pieceId);
    const spec = this.specOf(piece.kind);
    const reachable = reachableCells(
      this.state.boardSize,
      this.wallsSet,
      occupied,
      { r: piece.r, c: piece.c },
      spec,
    );
    const hit = reachable.find((p) => p.r === to.r && p.c === to.c);
    if (!hit) {
      client.send("action_rejected", { reason: "그 자리로는 이동할 수 없습니다." });
      return;
    }

    this.state.lastFromR = piece.r;
    this.state.lastFromC = piece.c;
    piece.r = to.r;
    piece.c = to.c;
    this.state.lastToR = to.r;
    this.state.lastToC = to.c;
    this.state.movedThisTurn = true;

    void this.logMove(userId, "move", {
      piece_id: piece.id,
      kind: piece.kind,
      from: [this.state.lastFromR, this.state.lastFromC],
      to: [to.r, to.c],
    });

    // 벽 단계 안내 (타이머는 유지, 플레이어가 벽까지 끝내야 턴 넘어감)
    this.broadcastTurn("move_done");
  }

  private handleWall(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("action_rejected", { reason: "플레이 단계가 아닙니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player || player.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return;
    }
    if (!this.state.movedThisTurn) {
      client.send("action_rejected", { reason: "이동 또는 이동 skip 후에 벽 설치가 가능합니다." });
      return;
    }
    const parsed = parseWallPayload(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 벽 요청" });
      return;
    }
    if (!canPlaceWall(this.state.boardSize, this.wallsSet, parsed.orient, parsed.r, parsed.c)) {
      client.send("action_rejected", { reason: "벽을 설치할 수 없는 자리" });
      return;
    }
    this.placeWall(parsed.orient, parsed.r, parsed.c, player.sessionIndex);
    player.wallsPlaced += 1;

    void this.logMove(userId, "wall", {
      orient: parsed.orient,
      r: parsed.r,
      c: parsed.c,
    });

    this.advancePlayTurn();
  }

  private handleSkip(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const player = this.state.players.get(userId);
    if (!player || player.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return;
    }
    const kind = parseSkipKind(payload);
    if (!kind) {
      client.send("action_rejected", { reason: "skip kind 누락" });
      return;
    }
    if (this.state.phase !== "playing") {
      client.send("action_rejected", { reason: "지금은 skip할 수 없습니다." });
      return;
    }

    if (kind === "move") {
      if (this.state.movedThisTurn) {
        client.send("action_rejected", { reason: "이미 이동 단계가 끝났습니다." });
        return;
      }
      // 이동 가능한 말이 하나라도 있으면 skip 불가(= 임의 멈춤 금지, 필수 이동 규칙에 가까움)
      // 단, 모든 말이 이동 불가일 때만 skip 허용.
      if (this.anyMovable(player.sessionIndex)) {
        client.send("action_rejected", { reason: "이동 가능한 말이 있을 때는 skip할 수 없습니다." });
        return;
      }
      this.state.movedThisTurn = true;
      void this.logMove(userId, "skip", { kind: "move" });
      this.broadcastTurn("move_done");
      return;
    }

    // kind === 'wall'
    if (!this.state.movedThisTurn) {
      client.send("action_rejected", { reason: "이동 단계가 먼저입니다." });
      return;
    }
    // 벽 설치 가능 자리가 있으면 skip 불가. 다 찬 경우에만 허용.
    if (this.anyWallPlaceable()) {
      client.send("action_rejected", { reason: "설치 가능한 벽이 남아있을 때는 skip할 수 없습니다." });
      return;
    }
    void this.logMove(userId, "skip", { kind: "wall" });
    this.advancePlayTurn();
  }

  // ------------------------------------------------------------
  // 자동 액션 (타임아웃)
  // ------------------------------------------------------------

  private autoPlaceRandom() {
    const userId = this.playerOrder[this.state.currentPlayerIndex];
    const occupied = this.occupiedSetExcluding(null);
    const empties: Array<{ r: number; c: number }> = [];
    for (let r = 0; r < this.state.boardSize; r++) {
      for (let c = 0; c < this.state.boardSize; c++) {
        if (!occupied.has(cellKey(r, c))) empties.push({ r, c });
      }
    }
    if (empties.length === 0) {
      this.advanceSetup();
      return;
    }
    const spot = empties[Math.floor(Math.random() * empties.length)];
    const myCount = this.countPiecesOf(this.state.currentPlayerIndex);
    const kind = PIECE_KIND_BY_SETUP_ORDER[myCount] ?? "circle";
    const piece = new WallGoPieceState();
    piece.playerIndex = this.state.currentPlayerIndex;
    piece.r = spot.r;
    piece.c = spot.c;
    piece.kind = kind;
    piece.id = `p${piece.playerIndex}_${myCount}`;
    this.state.pieces.push(piece);
    this.state.lastFromR = spot.r;
    this.state.lastFromC = spot.c;
    this.state.lastToR = spot.r;
    this.state.lastToC = spot.c;

    void this.logMove(userId, "place", {
      piece_id: piece.id,
      kind,
      at: [spot.r, spot.c],
      auto: true,
    });
    this.advanceSetup();
  }

  /** 자동 이동. 성공하면 true. 이동 가능한 말이 없으면 false. */
  private autoMoveRandom(): boolean {
    const idx = this.state.currentPlayerIndex;
    const myPieces = this.state.pieces.filter((p) => p.playerIndex === idx);
    const candidates = [...myPieces].sort(() => Math.random() - 0.5);
    for (const piece of candidates) {
      const occupied = this.occupiedSetExcluding(piece.id);
      const to = pickRandomReachable(
        this.state.boardSize,
        this.wallsSet,
        occupied,
        { r: piece.r, c: piece.c },
        this.specOf(piece.kind),
      );
      if (to) {
        this.state.lastFromR = piece.r;
        this.state.lastFromC = piece.c;
        piece.r = to.r;
        piece.c = to.c;
        this.state.lastToR = to.r;
        this.state.lastToC = to.c;
        this.state.movedThisTurn = true;
        const userId = this.playerOrder[idx];
        void this.logMove(userId, "move", {
          piece_id: piece.id,
          kind: piece.kind,
          from: [this.state.lastFromR, this.state.lastFromC],
          to: [to.r, to.c],
          auto: true,
        });
        return true;
      }
    }
    return false;
  }

  private autoWallRandom() {
    const w = pickRandomWall(this.state.boardSize, this.wallsSet);
    if (!w) return;
    const idx = this.state.currentPlayerIndex;
    this.placeWall(w.orient, w.r, w.c, idx);
    const player = this.state.players.get(this.playerOrder[idx]);
    if (player) player.wallsPlaced += 1;
    const userId = this.playerOrder[idx];
    void this.logMove(userId, "wall", {
      orient: w.orient,
      r: w.r,
      c: w.c,
      auto: true,
    });
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------

  private checkTerminal(): boolean {
    const regions = computeRegions(
      this.state.boardSize,
      this.wallsSet,
      this.piecesAtCellMap(),
    );
    return isTerminal(regions);
  }

  private async endGame(reason: "terminal" | "abandoned") {
    if (this.finalized) return;
    this.finalized = true;
    this.clearTurnTimer();
    this.state.phase = "ended";

    const regions = computeRegions(
      this.state.boardSize,
      this.wallsSet,
      this.piecesAtCellMap(),
    );
    const scoresByIndex = scoreRegions(regions);

    // state.players.score 채우기
    this.state.players.forEach((p) => {
      p.score = scoresByIndex.get(p.sessionIndex) ?? 0;
    });

    const rankings = this.rankings(scoresByIndex);
    const winner = rankings.find((r) => r.rank === 1);
    if (winner) this.state.winnerId = winner.userId;

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings, regions);
    } catch (e) {
      console.error(`[wallgo:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[wallgo:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      rankings,
      regions: regions.map((r) => ({
        cells: r.cells.map((p) => [p.r, p.c]),
        owners: [...r.owners],
        score: r.owners.size === 1 ? r.cells.length : 0,
      })),
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  private async persistEnd(
    rankings: Rankings,
    regions: ReadonlyArray<{ cells: { r: number; c: number }[]; owners: Set<number> }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const n = this.playerOrder.length;
    const isPractice = isPracticeSession(this.playerOrder);

    const resultRows = rankings.map((r) => {
      const player = this.state.players.get(r.userId);
      const points = isPractice
        ? 0
        : player?.forfeited
          ? FORFEIT_PENALTY_POINTS
          : pointsForRank(r.rank, n);
      return {
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank: r.rank,
        points_awarded: points,
        final_score: r.score,
        payload: { walls_placed: r.wallsPlaced, session_index: r.sessionIndex },
      };
    });

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: rankings.find((r) => r.rank === 1)?.userId ?? null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[wallgo:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error) console.error(`[wallgo:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) wallgo_games final_*
    {
      const final_scores: Record<string, { score: number; walls_placed: number }> = {};
      for (const r of rankings) {
        final_scores[r.userId] = { score: r.score, walls_placed: r.wallsPlaced };
      }
      const final_regions = regions.map((region) => ({
        cells: region.cells.map((p) => [p.r, p.c]),
        owners: [...region.owners],
        neutral: region.owners.size !== 1,
        score: region.owners.size === 1 ? region.cells.length : 0,
      }));
      const final_walls = this.state.walls.map((w) => ({
        orient: w.orient,
        r: w.r,
        c: w.c,
        by: w.byIndex,
      }));
      const { error } = await sb
        .from("wallgo_games")
        .update({ final_scores, final_regions, final_walls })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[wallgo:${this.roomId}] wallgo_games update:`, error.message);
    }

    // 4) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[wallgo:${this.roomId}] rooms update:`, error.message);
    }

    // 5) profiles
    if (!isPractice) {
      for (const r of resultRows) {
        const isWinner = r.rank === 1;
        const { data: prof } = await sb
          .from("profiles")
          .select("total_points, wins, losses, games_played")
          .eq("id", r.user_id)
          .maybeSingle();
        if (!prof) continue;
        const { error } = await sb
          .from("profiles")
          .update({
            total_points: prof.total_points + r.points_awarded,
            wins: prof.wins + (isWinner ? 1 : 0),
            losses: prof.losses + (isWinner ? 0 : 1),
            games_played: prof.games_played + 1,
          })
          .eq("id", r.user_id);
        if (error) console.error(`[wallgo:${this.roomId}] profiles(${r.user_id}) update:`, error.message);
      }
    }

    console.log(
      `[wallgo:${this.roomId}] persist complete players=${n} winner=${rankings.find((r) => r.rank === 1)?.nickname ?? "none"}`,
    );

    return resultRows.map((r) => ({ userId: r.user_id, pointsAwarded: r.points_awarded }));
  }

  // ------------------------------------------------------------
  // 유틸
  // ------------------------------------------------------------

  private placeWall(orient: Orient, r: number, c: number, byIdx: number) {
    const key = wallKey(orient, r, c);
    if (this.wallsSet.has(key)) return;
    this.wallsSet.add(key);
    const w = new WallGoWallState();
    w.orient = orient;
    w.r = r;
    w.c = c;
    w.byIndex = byIdx;
    this.state.walls.push(w);
  }

  private pieceById(id: string): WallGoPieceState | undefined {
    return this.state.pieces.find((p) => p.id === id);
  }

  private countPiecesOf(playerIndex: number): number {
    let n = 0;
    for (const p of this.state.pieces) if (p.playerIndex === playerIndex) n++;
    return n;
  }

  private occupiedSetExcluding(exceptPieceId: string | null): Set<string> {
    const s = new Set<string>();
    for (const p of this.state.pieces) {
      if (exceptPieceId !== null && p.id === exceptPieceId) continue;
      if (p.r < 0 || p.c < 0) continue;
      s.add(cellKey(p.r, p.c));
    }
    return s;
  }

  private piecesAtCellMap(): Map<string, number> {
    const m = new Map<string, number>();
    for (const p of this.state.pieces) {
      if (p.r < 0 || p.c < 0) continue;
      m.set(cellKey(p.r, p.c), p.playerIndex);
    }
    return m;
  }

  private anyMovable(playerIndex: number): boolean {
    for (const piece of this.state.pieces) {
      if (piece.playerIndex !== playerIndex) continue;
      const occupied = this.occupiedSetExcluding(piece.id);
      if (
        pieceCanMove(
          this.state.boardSize,
          this.wallsSet,
          occupied,
          { r: piece.r, c: piece.c },
          this.specOf(piece.kind),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private specOf(kind: string): MoveSpec {
    return MOVE_SPEC[kind as PieceKind] ?? MOVE_SPEC.circle;
  }

  private anyWallPlaceable(): boolean {
    const size = this.state.boardSize;
    const total = 2 * size * (size - 1);
    return this.wallsSet.size < total;
  }

  private rankings(scoresByIndex: ReadonlyMap<number, number>): Rankings {
    const list: Rankings = [];
    this.state.players.forEach((p) => {
      list.push({
        userId: p.userId,
        nickname: p.nickname,
        score: scoresByIndex.get(p.sessionIndex) ?? 0,
        wallsPlaced: p.wallsPlaced,
        sessionIndex: p.sessionIndex,
        rank: 0,
      });
    });
    // 정렬: 점수 내림차순, 동점시 벽 적게 설치한 쪽(= tie_break='fewer_walls')
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.wallsPlaced !== b.wallsPlaced) return a.wallsPlaced - b.wallsPlaced;
      return a.sessionIndex - b.sessionIndex;
    });
    // 공동 등수
    let rank = 0;
    let prevScore = Number.POSITIVE_INFINITY;
    let prevWalls = -1;
    list.forEach((r, i) => {
      if (r.score < prevScore || r.wallsPlaced > prevWalls) {
        rank = i + 1;
        prevScore = r.score;
        prevWalls = r.wallsPlaced;
      }
      r.rank = rank;
    });
    return list;
  }

  private broadcastTurn(reason: string) {
    this.broadcast("turn", {
      reason,
      phase: this.state.phase,
      setupIndex: this.state.setupIndex,
      turnIndex: this.state.turnIndex,
      currentPlayerIndex: this.state.currentPlayerIndex,
      currentUserId: this.playerOrder[this.state.currentPlayerIndex],
      movedThisTurn: this.state.movedThisTurn,
      deadline: this.state.turnDeadline,
    });
  }

  private async logMove(
    userId: string,
    kind: "place" | "move" | "wall" | "skip",
    payload: Record<string, unknown>,
  ) {
    const sb = getServiceClient();
    const turnIdx = this.dbTurnCounter++;
    const { error } = await sb.from("wallgo_moves").insert({
      session_id: this.state.sessionId,
      turn_index: turnIdx,
      action_index: 0,
      user_id: userId,
      action_kind: kind,
      payload,
    });
    if (error) {
      console.error(`[wallgo:${this.roomId}] wallgo_moves insert:`, error.message);
    }
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parsePoint(payload: unknown): { r: number; c: number } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const at = p.at;
  if (!Array.isArray(at) || at.length !== 2) return null;
  const r = typeof at[0] === "number" ? Math.floor(at[0]) : NaN;
  const c = typeof at[1] === "number" ? Math.floor(at[1]) : NaN;
  if (!Number.isFinite(r) || !Number.isFinite(c)) return null;
  return { r, c };
}

function parseMovePayload(payload: unknown):
  | { pieceId: string; to: { r: number; c: number } }
  | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.pieceId !== "string" || p.pieceId.length === 0) return null;
  const to = p.to;
  if (!Array.isArray(to) || to.length !== 2) return null;
  const r = typeof to[0] === "number" ? Math.floor(to[0]) : NaN;
  const c = typeof to[1] === "number" ? Math.floor(to[1]) : NaN;
  if (!Number.isFinite(r) || !Number.isFinite(c)) return null;
  return { pieceId: p.pieceId, to: { r, c } };
}

function parseWallPayload(payload: unknown):
  | { orient: Orient; r: number; c: number }
  | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.orient !== "h" && p.orient !== "v") return null;
  const r = typeof p.r === "number" ? Math.floor(p.r) : NaN;
  const c = typeof p.c === "number" ? Math.floor(p.c) : NaN;
  if (!Number.isFinite(r) || !Number.isFinite(c)) return null;
  return { orient: p.orient, r, c };
}

function parseSkipKind(payload: unknown): "move" | "wall" | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.kind === "move" || p.kind === "wall") return p.kind;
  return null;
}
