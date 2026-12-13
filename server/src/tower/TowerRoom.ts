import { Client, Delayed, Room } from "colyseus";
import {
  TowerBlockState,
  TowerContainer,
  TowerPlayerState,
  TowerState,
} from "./schema/TowerState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, isPracticeSession, pointsForRank } from "../lib/tournament/scoring";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import {
  applyFlip,
  applyMove,
  canFlip,
  canMove,
  makeBoard,
  towerBlocks,
  type Block,
  type BoardState,
  type Coord,
} from "./rules/blocks";
import { matchesTarget } from "./rules/evaluate";
import { DIFFICULTY_SPECS, generatePuzzle } from "./rules/puzzle";
import { solvePuzzle, type SolverStep } from "./rules/solver";
import {
  isBiddingDone,
  selectChallenger,
  validateBid,
  type BidEntry,
} from "./rules/bidding";
import { applyRoundResult, checkWinner, type PlayerScore } from "./rules/scoring";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type RulesSnapshot = {
  difficulty: "easy" | "normal" | "hard" | "expert";
  playersMin: number;
  playersMax: number;
  towersCount: number;
  blockCount: number;
  towerHeightMax: number;
  targetScore: number;
  bidSeconds: number;
  challengeSeconds: number;
  allowedOps: string[];
  scoreSuccess: number;
  scoreFail: number;
};

/**
 * Tower of Equations Room.
 *
 * phase 흐름:
 *   waiting → problem_reveal (2s) → bidding (bidSeconds)
 *     → challenge (challengeSeconds) → resolve (1.5s) → next round | ended
 */
export class TowerRoom extends Room<TowerState> {
  state = new TowerState();
  maxClients = 6;
  autoDispose = true;

  private started = false;
  private finalized = false;

  private rules!: RulesSnapshot;
  private playerOrderSeats: string[] = [];
  private currentBlocks: Block[] = [];
  private currentBoard: BoardState | null = null;
  private roundBids: BidEntry[] = [];
  private bidSeqCounter = 0;
  private phaseTimer?: Delayed;
  private seedBase = 0;
  /** 현재 라운드 솔버의 최소-이동 경로. 봇이 챌린지 수행 시 이 경로를 그대로 재생. */
  private currentSolverPath: SolverStep[] = [];
  /** 챌린지 중 현재까지 재생한 solver step index. */
  private botReplayCursor = 0;

  async onCreate(options: CreateOptions) {
    if (!options?.gameId) throw new Error("gameId is required");
    const sb = getServiceClient();
    const { data: session, error } = await sb
      .from("game_sessions")
      .select("id, room_id, game_type, player_order, ended_at")
      .eq("id", options.gameId)
      .maybeSingle();
    if (error) throw new Error(`load session: ${error.message}`);
    if (!session) throw new Error(`session ${options.gameId} not found`);
    if (session.ended_at) throw new Error(`session already ended`);
    if (session.game_type !== "tower_equation_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrderSeats = (session.player_order ?? []) as string[];
    const n = this.playerOrderSeats.length;
    if (n < 2 || n > 6) throw new Error(`tower requires 2..6 players, got ${n}`);
    this.maxClients = n;

    // 룰 로드 — 기본 'normal' (추후 /rooms/new 에서 difficulty 선택 지원 시 확장)
    const { data: ruleRow } = await sb
      .from("tower_equation_rules")
      .select("*")
      .eq("difficulty", "normal")
      .maybeSingle();
    if (!ruleRow) throw new Error("tower_equation_rules seed not found for 'normal'");

    this.rules = {
      difficulty: ruleRow.difficulty as RulesSnapshot["difficulty"],
      playersMin: ruleRow.players_min as number,
      playersMax: ruleRow.players_max as number,
      towersCount: ruleRow.towers_count as number,
      blockCount: ruleRow.block_count as number,
      towerHeightMax: ruleRow.tower_height_max as number,
      targetScore: ruleRow.target_score as number,
      bidSeconds: ruleRow.bid_seconds as number,
      challengeSeconds: ruleRow.challenge_seconds as number,
      allowedOps: ruleRow.allowed_ops as string[],
      scoreSuccess: ruleRow.score_success as number,
      scoreFail: ruleRow.score_fail as number,
    };

    this.seedBase = Math.floor(Math.random() * 0x7fffffff);
    this.state.sessionId = session.id;
    this.state.roomId = session.room_id as string;
    this.state.difficulty = this.rules.difficulty;
    this.state.targetScore = this.rules.targetScore;

    // 프로필 로드
    const { data: profiles } = await sb
      .from("profiles")
      .select("id, username, avatar_url")
      .in("id", this.playerOrderSeats);
    const profileById = new Map<string, { nickname: string; avatar: string }>();
    for (const p of profiles ?? []) {
      profileById.set(p.id as string, {
        nickname: (p.username as string) ?? "익명",
        avatar: (p.avatar_url as string) ?? "",
      });
    }

    for (let i = 0; i < this.playerOrderSeats.length; i++) {
      const uid = this.playerOrderSeats[i];
      const ps = new TowerPlayerState();
      ps.userId = uid;
      ps.nickname = profileById.get(uid)?.nickname ?? "익명";
      ps.avatarUrl = profileById.get(uid)?.avatar ?? "";
      ps.turnOrder = i + 1;
      ps.score = 0;
      ps.connected = false;
      this.state.players.set(uid, ps);
      this.state.playerOrder.push(uid);
    }

    await sb.from("tower_equation_games").insert({
      session_id: session.id,
      difficulty: this.rules.difficulty,
      rules_snapshot: this.rules,
      player_order: this.playerOrderSeats,
    });

    this.setupMessages();

    // 봇 자동 참가
    await this.autoJoinBots();
  }

  /**
   * player_order 에 있는 봇 user_id 들 connected=true 로 전환.
   * 전원 접속 완료되면 startRound.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrderSeats.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const p = this.state.players.get(botId);
      if (!p) continue;
      const profile = profiles.find((pr) => pr.id === botId);
      if (profile?.username) p.nickname = profile.username;
      if (profile?.avatar_url) p.avatarUrl = profile.avatar_url;
      p.connected = true;
      console.log(
        `[tower:${this.roomId}] bot joined ${p.nickname}(${botId.slice(0, 8)})`,
      );
    }
    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      this.startRound();
    }
  }

  async onAuth(_client: Client, options: JoinOptions): Promise<VerifiedUser> {
    return await verifySupabaseJwt(options?.token);
  }

  async onJoin(client: Client, _options: JoinOptions, auth: VerifiedUser) {
    const userId = auth.userId;
    client.userData = { userId };
    if (!this.playerOrderSeats.includes(userId)) {
      console.log(`[tower:${this.roomId}] reject non-participant user=${userId.slice(0, 8)}`);
      client.leave(1000, "not a participant");
      return;
    }
    const p = this.state.players.get(userId);
    if (p) p.connected = true;

    const connected = this.playerOrderSeats.filter((uid) => this.state.players.get(uid)?.connected).length;
    console.log(
      `[tower:${this.roomId}] onJoin user=${userId.slice(0, 8)} connected=${connected}/${this.playerOrderSeats.length} started=${this.started}`,
    );

    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      console.log(`[tower:${this.roomId}] all seats connected → startRound`);
      this.startRound();
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = (client.userData as { userId?: string } | undefined)?.userId;
    if (userId) {
      const p = this.state.players.get(userId);
      if (p) p.connected = false;
    }
    if (consented || this.state.phase === "ended") return;
    try {
      await this.allowReconnection(client, 60);
      if (userId) {
        const p = this.state.players.get(userId);
        if (p) p.connected = true;
      }
    } catch {
      // 재접속 실패 — 플레이어는 passed 처리
      if (userId) {
        const p = this.state.players.get(userId);
        if (p) p.passedThisRound = true;
      }
    }
  }

  async onDispose() {
    this.clearPhaseTimer();
    if (!this.finalized && this.state.sessionId) {
      // 게임이 실제로 시작되지 않았다면 session 은 그대로 두어 재입장이 가능하도록 함.
      // (이렇게 안 하면 방장이 창을 한번 닫거나 Fast Refresh 가 발생하면 session 이 ended 처리돼
      //  "session already ended" 로 재입장 불가능해짐.)
      if (!this.started) return;
      const sb = getServiceClient();
      const now = new Date().toISOString();
      await sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null);
      await sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .neq("status", "finished");
    }
  }

  // --------------------------------------------------------------
  // 메시지 핸들러 (7단계에서 상세 구현 — 여기선 뼈대 선언만)
  // --------------------------------------------------------------
  private setupMessages() {
    this.onMessage("bid", (client, raw: unknown) => this.handleBid(client, raw));
    this.onMessage("pass", (client) => this.handlePass(client));
    this.onMessage("move", (client, raw: unknown) => this.handleMove(client, raw));
    this.onMessage("flip", (client, raw: unknown) => this.handleFlip(client, raw));
    this.onMessage("submit", (client, raw: unknown) => this.handleSubmit(client, raw));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(
        `[tower:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`,
      );
      // 다인 전: 그냥 leave, 게임은 계속.
      client.leave();
    });
  }

  // --------------------------------------------------------------
  // 라운드 흐름
  // --------------------------------------------------------------
  private async startRound() {
    console.log(`[tower:${this.roomId}] startRound → round=${this.state.round + 1}`);
    this.state.round += 1;
    // 플레이어 상태 초기화
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (p) {
        p.passedThisRound = false;
        p.currentBid = 0;
      }
    }
    this.roundBids = [];
    this.bidSeqCounter = 0;

    // 문제 생성 + 솔버
    const spec = DIFFICULTY_SPECS[this.rules.difficulty];
    let puzzleWithSolve:
      | { puzzle: ReturnType<typeof generatePuzzle>; solve: number; path: SolverStep[] }
      | null = null;
    for (let i = 0; i < 20; i++) {
      const seed = this.seedBase + this.state.round * 1000 + i;
      const p = generatePuzzle({ seed, spec });
      if (!p) continue;
      const s = solvePuzzle({
        blocks: p.blocks,
        initialPlacement: p.initialPlacement,
        target: p.target,
      });
      if (s === null) continue;
      puzzleWithSolve = { puzzle: p, solve: s.optimalMoves, path: s.path };
      break;
    }
    if (!puzzleWithSolve || !puzzleWithSolve.puzzle) {
      console.error(`[tower:${this.roomId}] failed to generate puzzle for round ${this.state.round}`);
      void this.endGame();
      return;
    }
    const { puzzle, solve, path } = puzzleWithSolve;
    this.currentSolverPath = path;
    this.botReplayCursor = 0;
    console.log(
      `[tower:${this.roomId}] puzzle ready — target=${puzzle!.target} optimal=${solve} pathLen=${path.length}`,
    );

    this.currentBlocks = puzzle!.blocks;
    this.currentBoard = makeBoard(puzzle!.blocks, puzzle!.initialPlacement);

    // state 업데이트 — 블록 메타, 타워 배치
    this.state.blocks.clear();
    for (const b of puzzle!.blocks) {
      const bs = new TowerBlockState();
      bs.id = b.id;
      bs.kind = b.kind;
      bs.op = b.kind === "op" ? b.op : "";
      bs.value = b.value;
      this.state.blocks.set(String(b.id), bs);
    }
    this.state.towers.clear();
    for (const tw of puzzle!.initialPlacement) {
      const c = new TowerContainer();
      for (const id of tw) c.blockIds.push(id);
      this.state.towers.push(c);
    }

    this.state.targetNumber = puzzle!.target;
    this.state.optimalMoves = solve;
    this.state.maxBid = Math.max(solve + spec.blockCount, spec.blockCount * 3);
    this.state.challengerId = "";
    this.state.challengerBid = 0;
    this.state.movesUsed = 0;

    // Phase: problem_reveal → bidding
    this.state.phase = "problem_reveal";
    const revealDeadline = Date.now() + 2000;
    this.state.phaseDeadline = revealDeadline;
    this.broadcast("round_started", {
      round: this.state.round,
      target: puzzle!.target,
      optimalMoves: solve,
      maxBid: this.state.maxBid,
    });
    this.schedulePhaseTimeout(revealDeadline, () => this.enterBidding());
  }

  private enterBidding() {
    this.state.phase = "bidding";
    const deadline = Date.now() + this.rules.bidSeconds * 1000;
    this.state.phaseDeadline = deadline;
    this.broadcast("bidding_started", { deadline });
    this.schedulePhaseTimeout(deadline, () => this.endBidding());
    this.scheduleBotBids();
  }

  private endBidding() {
    const challenger = selectChallenger(this.roundBids);
    if (!challenger) {
      // 아무도 선언하지 않음 → 라운드 스킵 (점수 변동 없음)
      this.broadcast("round_skipped", { reason: "no_bidders" });
      this.afterRound(null);
      return;
    }
    this.state.challengerId = challenger.userId;
    this.state.challengerBid = challenger.value;
    this.state.movesUsed = 0;
    this.enterChallenge();
  }

  private enterChallenge() {
    this.state.phase = "challenge";
    const deadline = Date.now() + this.rules.challengeSeconds * 1000;
    this.state.phaseDeadline = deadline;
    this.botReplayCursor = 0;
    this.broadcast("challenge_started", {
      challengerId: this.state.challengerId,
      bid: this.state.challengerBid,
      deadline,
    });
    this.schedulePhaseTimeout(deadline, () => this.resolveChallenge(false, null, "timeout"));
    // 도전자가 봇이면 챌린지 자동 수행
    if (isBotUserId(this.state.challengerId)) {
      this.clock.setTimeout(() => this.botChallengeStep(this.state.challengerId), botThinkDelay());
    }
  }

  private resolveChallenge(success: boolean, towerIndex: number | null, reason: string) {
    this.clearPhaseTimer();
    this.state.phase = "resolve";
    const challengerId = this.state.challengerId;
    const scoreUpdate: PlayerScore[] = this.playerOrderSeats.map((uid) => ({
      userId: uid,
      score: this.state.players.get(uid)?.score ?? 0,
    }));
    const next = applyRoundResult(
      scoreUpdate,
      challengerId,
      success,
      this.rules.scoreSuccess,
      this.rules.scoreFail,
    );
    for (const s of next) {
      const p = this.state.players.get(s.userId);
      if (p) p.score = s.score;
    }
    this.broadcast("challenge_resolved", {
      challengerId,
      success,
      towerIndex,
      reason,
      movesUsed: this.state.movesUsed,
      bid: this.state.challengerBid,
    });
    void this.persistRound(success, towerIndex);
    this.afterRound(challengerId);
  }

  private afterRound(_challengerId: string | null) {
    // 승자 체크
    const scores: PlayerScore[] = this.playerOrderSeats.map((uid) => ({
      userId: uid,
      score: this.state.players.get(uid)?.score ?? 0,
    }));
    const winner = checkWinner(scores, this.rules.targetScore);
    if (winner) {
      this.state.winnerId = winner;
      void this.endGame();
      return;
    }
    const deadline = Date.now() + 1500;
    this.state.phaseDeadline = deadline;
    this.schedulePhaseTimeout(deadline, () => this.startRound());
  }

  // --------------------------------------------------------------
  // 메시지 핸들러 본체
  // --------------------------------------------------------------
  private handleBid(client: Client, raw: unknown) {
    if (this.state.phase !== "bidding") return;
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (!raw || typeof raw !== "object") return;
    const value = (raw as { value?: unknown }).value;
    if (typeof value !== "number" || !Number.isInteger(value)) return;

    const passed = new Set<string>();
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (p?.passedThisRound) passed.add(uid);
    }

    const result = validateBid(
      value,
      this.roundBids,
      passed,
      userId,
      this.state.optimalMoves,
      this.state.maxBid,
    );
    if (!result.ok) {
      client.send("bid_rejected", { reason: result.reason, value });
      return;
    }

    const seq = ++this.bidSeqCounter;
    this.roundBids.push({ userId, value, seq });
    const p = this.state.players.get(userId);
    if (p) p.currentBid = value;

    this.broadcast("bid_placed", { userId, value, seq });

    void getServiceClient()
      .from("tower_equation_bids")
      .insert({
        session_id: this.state.sessionId,
        round: this.state.round,
        user_id: userId,
        bid: value,
        seq,
      })
      .then(({ error }) => {
        if (error) console.error(`[tower:${this.roomId}] bid insert:`, error.message);
      });

    this.checkBiddingDone();
  }

  private handlePass(client: Client) {
    if (this.state.phase !== "bidding") return;
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p || p.passedThisRound) return;
    p.passedThisRound = true;
    this.broadcast("pass_placed", { userId });
    this.checkBiddingDone();
  }

  private checkBiddingDone() {
    const passed = new Set<string>();
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (p?.passedThisRound) passed.add(uid);
    }
    if (isBiddingDone(this.playerOrderSeats, passed, this.roundBids)) {
      this.endBidding();
    }
  }

  private handleMove(client: Client, raw: unknown) {
    if (this.state.phase !== "challenge") return;
    const userId = this.userIdOf(client);
    if (!userId || userId !== this.state.challengerId) return;
    if (!this.currentBoard) return;
    if (!raw || typeof raw !== "object") return;
    const from = (raw as { from?: unknown }).from;
    const to = (raw as { to?: unknown }).to;
    if (typeof from !== "number" || typeof to !== "number") return;
    if (!canMove(this.currentBoard, from, to)) {
      client.send("move_rejected", { reason: "invalid_move", from, to });
      return;
    }
    this.currentBoard = applyMove(this.currentBoard, from, to);
    this.syncTowersToState();
    this.state.movesUsed += 1;
    this.broadcast("move_applied", { userId, from, to, movesUsed: this.state.movesUsed });
    this.logMove(userId, "move", { from, to });
    this.checkBidExceeded();
  }

  private handleFlip(client: Client, raw: unknown) {
    if (this.state.phase !== "challenge") return;
    const userId = this.userIdOf(client);
    if (!userId || userId !== this.state.challengerId) return;
    if (!this.currentBoard) return;
    if (!raw || typeof raw !== "object") return;
    const coordsRaw = (raw as { coords?: unknown }).coords;
    if (!Array.isArray(coordsRaw)) return;
    const coords: Coord[] = [];
    for (const c of coordsRaw) {
      if (!c || typeof c !== "object") return;
      const tower = (c as { tower?: unknown }).tower;
      const index = (c as { index?: unknown }).index;
      if (typeof tower !== "number" || typeof index !== "number") return;
      coords.push({ tower, index });
    }
    if (!canFlip(this.currentBoard, coords)) {
      client.send("flip_rejected", { reason: "invalid_flip" });
      return;
    }
    this.currentBoard = applyFlip(this.currentBoard, coords);
    this.syncTowersToState();
    this.state.movesUsed += 1;
    this.broadcast("flip_applied", { userId, coords, movesUsed: this.state.movesUsed });
    this.logMove(userId, "flip", { coords });
    this.checkBidExceeded();
  }

  private handleSubmit(client: Client, raw: unknown) {
    if (this.state.phase !== "challenge") return;
    const userId = this.userIdOf(client);
    if (!userId || userId !== this.state.challengerId) return;
    if (!this.currentBoard) return;
    if (!raw || typeof raw !== "object") return;
    const towerIndex = (raw as { tower?: unknown }).tower;
    if (typeof towerIndex !== "number") return;
    if (towerIndex < 0 || towerIndex >= this.currentBoard.towers.length) return;

    const list = towerBlocks(this.currentBoard, towerIndex);
    const ok = matchesTarget(list, this.state.targetNumber);
    if (!ok) {
      this.logMove(userId, "submit", { tower: towerIndex, result: "wrong" });
      this.resolveChallenge(false, towerIndex, "wrong_formula");
      return;
    }
    if (this.state.movesUsed > this.state.challengerBid) {
      this.logMove(userId, "submit", { tower: towerIndex, result: "over_bid" });
      this.resolveChallenge(false, towerIndex, "over_bid");
      return;
    }
    this.logMove(userId, "submit", { tower: towerIndex, result: "ok" });
    this.resolveChallenge(true, towerIndex, "ok");
  }

  private checkBidExceeded() {
    if (this.state.movesUsed > this.state.challengerBid) {
      this.resolveChallenge(false, null, "over_bid");
    }
  }

  private syncTowersToState() {
    if (!this.currentBoard) return;
    // towers 는 ArraySchema<TowerContainer>. 각 컨테이너의 blockIds 를 갱신.
    for (let i = 0; i < this.currentBoard.towers.length; i++) {
      const tw = this.state.towers[i];
      if (!tw) continue;
      tw.blockIds.clear();
      for (const id of this.currentBoard.towers[i]) tw.blockIds.push(id);
    }
  }

  private logMove(userId: string, kind: "move" | "flip" | "submit" | "timeout", payload: Record<string, unknown>) {
    void getServiceClient()
      .from("tower_equation_moves")
      .insert({
        session_id: this.state.sessionId,
        round: this.state.round,
        user_id: userId,
        move_seq: this.state.movesUsed,
        move_kind: kind,
        payload,
      })
      .then(({ error }) => {
        if (error) console.error(`[tower:${this.roomId}] move insert:`, error.message);
      });
  }

  // --------------------------------------------------------------
  // 종료
  // --------------------------------------------------------------
  private async endGame() {
    if (this.finalized) return;
    this.finalized = true;
    this.clearPhaseTimer();
    this.state.phase = "ended";
    await this.persistEnd();
    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[tower:${this.roomId}] auto-resolve failed:`, e),
    );
    this.broadcast("game_ended", { winnerId: this.state.winnerId || null });
    this.clock.setTimeout(() => this.disconnect(), 30_000);
  }

  private async persistRound(success: boolean, towerIndex: number | null) {
    try {
      const sb = getServiceClient();
      await sb.from("tower_equation_rounds").upsert({
        session_id: this.state.sessionId,
        round: this.state.round,
        target_number: this.state.targetNumber,
        initial_blocks: this.currentBlocks.map((b) => ({ ...b })),
        initial_placement: this.state.towers.map((t) => t.blockIds.toArray()),
        optimal_moves: this.state.optimalMoves,
        winner_user_id: success ? this.state.challengerId : null,
        moves_used: this.state.movesUsed,
        bid_declared: this.state.challengerBid,
        formula:
          success && towerIndex !== null && this.currentBoard
            ? formulaString(towerBlocks(this.currentBoard, towerIndex))
            : null,
        success,
        resolved_at: new Date().toISOString(),
      });
    } catch (e) {
      console.error(`[tower:${this.roomId}] persistRound:`, e);
    }
  }

  private async persistEnd() {
    try {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      const n = this.playerOrderSeats.length;

      // 연습 세션(봇 포함) 여부 — 모든 포인트 0 + profiles 업데이트 skip.
      const isPractice = isPracticeSession(this.playerOrderSeats);

      const rows = this.playerOrderSeats.map((uid) => {
        const p = this.state.players.get(uid);
        return { userId: uid, score: p?.score ?? 0 };
      });
      rows.sort((a, b) => {
        if (a.score !== b.score) return b.score - a.score;
        return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
      });
      const resultRows = rows.map((r, i) => {
        const player = this.state.players.get(r.userId);
        const forfeited = player?.forfeited === true;
        const pts = isPractice
          ? 0
          : forfeited
            ? FORFEIT_PENALTY_POINTS
            : pointsForRank(i + 1, n);
        return {
          session_id: this.state.sessionId,
          user_id: r.userId,
          rank: i + 1,
          points_awarded: pts,
          final_score: r.score,
          payload: { score: r.score, forfeited },
        };
      });

      await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: this.state.winnerId || null })
        .eq("id", this.state.sessionId);
      await sb.from("game_session_results").insert(resultRows);
      await sb
        .from("tower_equation_games")
        .update({
          final_scores: Object.fromEntries(rows.map((r) => [r.userId, r.score])),
          final_rankings: resultRows,
          ended_at: now,
        })
        .eq("session_id", this.state.sessionId);
      await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (!isPractice) {
        for (const r of resultRows) {
          const { data: prof } = await sb
            .from("profiles")
            .select("total_points, wins, losses, games_played")
            .eq("id", r.user_id)
            .maybeSingle();
          if (!prof) continue;
          const isWinner = r.user_id === this.state.winnerId && !!this.state.winnerId;
          await sb
            .from("profiles")
            .update({
              total_points: (prof.total_points as number) + r.points_awarded,
              wins: (prof.wins as number) + (isWinner ? 1 : 0),
              losses: (prof.losses as number) + (!isWinner && !!this.state.winnerId ? 1 : 0),
              games_played: (prof.games_played as number) + 1,
            })
            .eq("id", r.user_id);
        }
      }
    } catch (e) {
      console.error(`[tower:${this.roomId}] persistEnd:`, e);
    }
  }

  // --------------------------------------------------------------
  // 헬퍼
  // --------------------------------------------------------------
  protected userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }

  protected allSeatsConnected(): boolean {
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (!p?.connected) return false;
    }
    return true;
  }

  protected clearPhaseTimer() {
    if (this.phaseTimer) {
      this.phaseTimer.clear();
      this.phaseTimer = undefined;
    }
  }

  protected schedulePhaseTimeout(deadlineMs: number, fn: () => void) {
    this.clearPhaseTimer();
    const delay = Math.max(50, deadlineMs - Date.now());
    this.phaseTimer = this.clock.setTimeout(fn, delay);
  }

  // --------------------------------------------------------------
  // 봇 AI
  // --------------------------------------------------------------

  /** bidding phase: 각 봇이 생각 시간 후 bid 또는 pass. */
  private scheduleBotBids() {
    for (const uid of this.playerOrderSeats) {
      if (!isBotUserId(uid)) continue;
      const p = this.state.players.get(uid);
      if (!p || p.passedThisRound || p.currentBid > 0) continue;
      this.clock.setTimeout(() => this.botBid(uid), botThinkDelay());
    }
  }

  /**
   * 봇 비딩 heuristic — 고수 수준:
   *   - optimal 값을 "컨닝"해서 정확히 `optimal` 로 선언 (가장 타이트한 합법 bid).
   *   - 이미 누군가가 optimal 이하 bid 한 경우 (불가능한 과소 선언)엔 pass.
   *   - 경로 캐시가 없는 극히 드문 경우에는 optimal+1 로 보수적 선언.
   *   - 팀 룸이면 chalenger 선정에서 seq 선두 우선이라 빠르게 bid 하면 승률↑.
   */
  private botBid(userId: string) {
    if (this.state.phase !== "bidding") return;
    const p = this.state.players.get(userId);
    if (!p || p.passedThisRound || p.currentBid > 0) return;

    const optimal = this.state.optimalMoves;
    const existingBids = this.roundBids.map((b) => b.value);
    const curMin = existingBids.length > 0 ? Math.min(...existingBids) : null;

    // 캐시된 solver path 가 있으면 100% 성공 가능 → optimal 로 선언.
    // 없으면 보수적으로 optimal+1.
    const haveCachedPath = this.currentSolverPath.length === optimal && optimal > 0;
    const canReplay = haveCachedPath || optimal === 0;
    const desired = canReplay ? optimal : Math.min(optimal + 1, this.state.maxBid);

    // 이미 누군가가 desired 이하로 선언했다면 → 이길 수 없으므로 pass.
    if (curMin !== null && curMin <= desired) {
      p.passedThisRound = true;
      this.broadcast("pass_placed", { userId });
      this.checkBiddingDone();
      return;
    }

    // desired 가 optimal 미만이거나 maxBid 초과면 pass.
    if (desired < optimal || desired > this.state.maxBid) {
      p.passedThisRound = true;
      this.broadcast("pass_placed", { userId });
      this.checkBiddingDone();
      return;
    }

    const seq = ++this.bidSeqCounter;
    this.roundBids.push({ userId, value: desired, seq });
    p.currentBid = desired;
    this.broadcast("bid_placed", { userId, value: desired, seq });

    void getServiceClient()
      .from("tower_equation_bids")
      .insert({
        session_id: this.state.sessionId,
        round: this.state.round,
        user_id: userId,
        bid: desired,
        seq,
      })
      .then(({ error }) => {
        if (error) console.error(`[tower:${this.roomId}] bot bid insert:`, error.message);
      });

    this.checkBiddingDone();
  }

  /**
   * 봇 챌린지 — 고수 수준:
   *   - 캐시된 solver path 를 순서대로 재생 (move/flip).
   *   - 마지막 step 재생 후 정답 타워를 찾아 submit.
   *   - path 가 비어있으면 이미 정답 상태 → 바로 submit.
   *   - 캐시 손실 등 edge case fallback: 랜덤 move + best tower submit.
   */
  private botChallengeStep(userId: string) {
    if (this.state.phase !== "challenge") return;
    if (this.state.challengerId !== userId) return;
    if (!this.currentBoard) return;

    const path = this.currentSolverPath;
    const cursor = this.botReplayCursor;

    // 모든 solver step 재생 완료 → 정답 타워 찾아서 제출
    if (cursor >= path.length) {
      const best = this.pickBestTower();
      if (best?.exactMatch) {
        this.botSubmit(userId, best.tower);
      } else {
        // path 실행했는데 exactMatch 가 없다 — fallback: 가장 그럴듯한 타워 제출 (fail → 상대 승)
        this.botSubmit(userId, best?.tower ?? 0);
      }
      return;
    }

    const step = path[cursor];
    this.botReplayCursor += 1;

    if (step.kind === "move") {
      if (!canMove(this.currentBoard, step.from, step.to)) {
        // 캐시 손상 fallback
        this.botFallbackChallenge(userId);
        return;
      }
      this.currentBoard = applyMove(this.currentBoard, step.from, step.to);
      this.syncTowersToState();
      this.state.movesUsed += 1;
      this.broadcast("move_applied", {
        userId,
        from: step.from,
        to: step.to,
        movesUsed: this.state.movesUsed,
      });
      this.logMove(userId, "move", { from: step.from, to: step.to });
    } else {
      if (!canFlip(this.currentBoard, step.coords)) {
        this.botFallbackChallenge(userId);
        return;
      }
      this.currentBoard = applyFlip(this.currentBoard, step.coords);
      this.syncTowersToState();
      this.state.movesUsed += 1;
      this.broadcast("flip_applied", {
        userId,
        coords: step.coords,
        movesUsed: this.state.movesUsed,
      });
      this.logMove(userId, "flip", { coords: step.coords });
    }

    if (this.state.movesUsed > this.state.challengerBid) {
      this.resolveChallenge(false, null, "over_bid");
      return;
    }

    // 사람같은 리듬 (400~800ms) 으로 다음 step
    this.clock.setTimeout(() => this.botChallengeStep(userId), botThinkDelay(400, 800));
  }

  /** solver path 재생에 실패했을 때의 보수적 fallback — 기존 랜덤 로직. */
  private botFallbackChallenge(userId: string) {
    if (!this.currentBoard) return;
    const bid = this.state.challengerBid;
    const used = this.state.movesUsed;
    if (used >= bid) {
      const best = this.pickBestTower();
      this.botSubmit(userId, best?.tower ?? 0);
      return;
    }
    const move = this.pickRandomLegalMove();
    if (!move) {
      const best = this.pickBestTower();
      this.botSubmit(userId, best?.tower ?? 0);
      return;
    }
    this.currentBoard = applyMove(this.currentBoard, move.from, move.to);
    this.syncTowersToState();
    this.state.movesUsed += 1;
    this.broadcast("move_applied", {
      userId,
      from: move.from,
      to: move.to,
      movesUsed: this.state.movesUsed,
    });
    this.logMove(userId, "move", { from: move.from, to: move.to });
    if (this.state.movesUsed > this.state.challengerBid) {
      this.resolveChallenge(false, null, "over_bid");
      return;
    }
    // 즉시 제출 (fallback 상황에서는 더 깊이 가지 않음)
    const best = this.pickBestTower();
    this.clock.setTimeout(() => this.botSubmit(userId, best?.tower ?? 0), botThinkDelay(400, 800));
  }

  private botSubmit(userId: string, towerIndex: number) {
    if (!this.currentBoard) return;
    if (towerIndex < 0 || towerIndex >= this.currentBoard.towers.length) {
      towerIndex = 0;
    }
    const list = towerBlocks(this.currentBoard, towerIndex);
    const ok = matchesTarget(list, this.state.targetNumber);
    if (!ok) {
      this.logMove(userId, "submit", { tower: towerIndex, result: "wrong" });
      this.resolveChallenge(false, towerIndex, "wrong_formula");
      return;
    }
    if (this.state.movesUsed > this.state.challengerBid) {
      this.logMove(userId, "submit", { tower: towerIndex, result: "over_bid" });
      this.resolveChallenge(false, towerIndex, "over_bid");
      return;
    }
    this.logMove(userId, "submit", { tower: towerIndex, result: "ok" });
    this.resolveChallenge(true, towerIndex, "ok");
  }

  /** 각 타워를 평가해 target 과 정확히 매치되는 첫 타워, 또는 (에러 아닌) 평가 가능한 첫 타워 반환. */
  private pickBestTower(): { tower: number; exactMatch: boolean } | null {
    if (!this.currentBoard) return null;
    let fallback: number | null = null;
    for (let i = 0; i < this.currentBoard.towers.length; i++) {
      const list = towerBlocks(this.currentBoard, i);
      if (list.length === 0) continue;
      if (matchesTarget(list, this.state.targetNumber)) {
        return { tower: i, exactMatch: true };
      }
      if (fallback === null) fallback = i;
    }
    return fallback === null ? null : { tower: fallback, exactMatch: false };
  }

  /** 랜덤한 valid move(from→to) 하나. */
  private pickRandomLegalMove(): { from: number; to: number } | null {
    if (!this.currentBoard) return null;
    const n = this.currentBoard.towers.length;
    const candidates: Array<{ from: number; to: number }> = [];
    for (let from = 0; from < n; from++) {
      if (this.currentBoard.towers[from].length === 0) continue;
      for (let to = 0; to < n; to++) {
        if (from === to) continue;
        candidates.push({ from, to });
      }
    }
    if (candidates.length === 0) return null;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
}

function formulaString(blocks: Block[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.kind === "digit") parts.push(String(b.value));
    else parts.push(`${b.op}${b.value}`);
  }
  return parts.join(" ");
}
