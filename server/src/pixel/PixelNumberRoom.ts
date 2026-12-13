import { Client, Delayed, Room } from "colyseus";
import {
  PixelCardState,
  PixelNumberState,
  PixelPlayerState,
  PixelTargetState,
} from "./schema/PixelNumberState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import { generatePuzzle, verifyAnswer, type Puzzle } from "./rules/puzzle";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type RulesSnapshot = {
  player_count: number;
  card_count: number;
  total_rounds: number;
  public_targets_per_round: number;
  hidden_targets_on_final_round: number;
  answer_seconds: number;
  correct_points: number;
  hidden_points: number;
  difficulty: number;
  /** 'always_open' | 'after_public_resolved' | 'always_hidden_until_buzz' */
  hidden_reveal: string;
  /** 'shared' | 'none' — 기본 shared (공동 순위) */
  tiebreak: string;
};

const BETWEEN_ROUND_MS = 2500;
const BETWEEN_TARGET_MS = 1800;
const RESOLVED_FLASH_MS = 1200;

type Rankings = Array<{
  userId: string;
  nickname: string;
  score: number;
  correctCount: number;
  wrongCount: number;
  sessionIndex: number;
  rank: number;
}>;

/**
 * 픽셀 넘버 룸(pixel_v1).
 * 흐름: waiting → playing(라운드 1..N) → ended.
 * 라운드 내: 각 target 순차적으로 open → (buzz → answer → resolve|wrong) 반복.
 */
export class PixelNumberRoom extends Room<PixelNumberState> {
  state = new PixelNumberState();
  maxClients = 6;
  autoDispose = true;

  private playerOrder: string[] = [];
  private puzzle!: Puzzle;
  private snapshot!: RulesSnapshot;
  private answerTimer?: Delayed;
  private transitionTimer?: Delayed;
  private started = false;
  private finalized = false;
  private actionSeq = 0;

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
    if (session.game_type !== "pixel_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    const playerCount = this.playerOrder.length;

    // pixel_rules에서 설정 로드. 없으면 기본값으로.
    const { data: rules } = await sb
      .from("pixel_rules")
      .select("*")
      .eq("player_count", playerCount)
      .maybeSingle();

    const snapshot: RulesSnapshot = {
      player_count: playerCount,
      card_count: rules?.card_count ?? 15,
      total_rounds: rules?.total_rounds ?? 5,
      public_targets_per_round: rules?.public_targets_per_round ?? 3,
      hidden_targets_on_final_round: rules?.hidden_targets_on_final_round ?? 1,
      answer_seconds: rules?.answer_seconds ?? 10,
      correct_points: rules?.correct_points ?? 1,
      hidden_points: rules?.hidden_points ?? 3,
      difficulty: rules?.difficulty ?? 1,
      hidden_reveal: rules?.hidden_reveal ?? "after_public_resolved",
      tiebreak: rules?.tiebreak ?? "shared",
    };
    this.snapshot = snapshot;

    // 퍼즐 생성(서버 전용 데이터 포함)
    const seed = ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    this.puzzle = generatePuzzle({
      cardCount: snapshot.card_count,
      totalRounds: snapshot.total_rounds,
      publicTargetsPerRound: snapshot.public_targets_per_round,
      hiddenTargetsOnFinalRound: snapshot.hidden_targets_on_final_round,
      seed,
    });

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.totalRounds = snapshot.total_rounds;
    this.state.expectedPlayers = playerCount;
    this.state.answerSeconds = snapshot.answer_seconds;
    this.state.correctPoints = snapshot.correct_points;
    this.state.hiddenPoints = snapshot.hidden_points;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    // 카드 state 발행(15장 모두 공개)
    for (const c of this.puzzle.cards) {
      const cs = new PixelCardState();
      cs.id = c.id;
      for (const b of c.mask) cs.mask.push(b);
      this.state.cards.push(cs);
    }

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    // pixel_games insert (duplicate race 가드)
    const { error: pgErr } = await sb.from("pixel_games").insert({
      session_id: session.id,
      player_count: playerCount,
      seed,
      rules_snapshot: snapshot,
      // 민감 데이터: 정답 조합 포함. RLS는 service role 전용으로 묶어둠.
      puzzle: {
        cards: this.puzzle.cards,
        rounds: this.puzzle.rounds,
        solutions: this.puzzle.solutions,
      },
    });
    if (pgErr) {
      if (pgErr.code === "23505") {
        console.warn(
          `[pixel:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[pixel:${this.roomId}] pixel_games insert failed:`, pgErr.message);
    }

    this.onMessage("ping", (c) => c.send("pong", { ts: Date.now() }));
    this.onMessage("buzz", (c, p) => this.handleBuzz(c, p));
    this.onMessage("submit", (c, p) => this.handleSubmit(c, p));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(`[pixel:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    await this.autoJoinBots();

    console.log(
      `[pixel:${this.roomId}] created session=${session.id} players=${playerCount} rounds=${snapshot.total_rounds}`,
    );
  }

  /** player_order 중 봇 user_id 들을 state.players 에 등록. */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const p = new PixelPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      this.state.players.set(botId, p);
      console.log(
        `[pixel:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startRound(1);
    }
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

    const p = new PixelPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[pixel:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startRound(1);
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(
      `[pixel:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[pixel:${this.roomId}] reconnection timeout ${p.nickname}`);
    }
  }

  onDispose() {
    this.clearAnswerTimer();
    this.clearTransitionTimer();
    console.log(`[pixel:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[pixel:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[pixel:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 흐름
  // ------------------------------------------------------------

  private startRound(round: number) {
    this.clearTransitionTimer();
    this.clearAnswerTimer();

    if (round > this.state.totalRounds) {
      void this.endGame("complete");
      return;
    }

    this.state.phase = "playing";
    this.state.currentRound = round;
    this.state.currentTargets.clear();
    this.state.activeTargetIndex = -1;
    this.state.targetPhase = "idle";
    this.state.activeAnswererId = "";
    this.state.answerDeadline = 0;

    const spec = this.puzzle.rounds[round - 1];
    for (const t of spec.targets) {
      const ts = new PixelTargetState();
      ts.hidden = t.hidden;
      if (t.hidden && this.snapshot.hidden_reveal === "after_public_resolved") {
        // 비공개 유지
        ts.digit = 255;
        ts.revealed = false;
      } else {
        // always_open 또는 공개 목표
        ts.digit = t.digit;
        for (const b of t.mask) ts.mask.push(b);
        ts.revealed = t.hidden; // 비공개를 바로 공개한 경우는 revealed=true로 마킹
      }
      ts.resolved = false;
      ts.winnerId = "";
      this.state.currentTargets.push(ts);
    }

    this.broadcast("round_started", {
      round,
      totalRounds: this.state.totalRounds,
      targetsCount: spec.targets.length,
      hiddenCount: spec.targets.filter((t) => t.hidden).length,
    });

    void this.logAction(null, "round_started", { round });

    this.openNextTarget();
  }

  /**
   * 다음 활성 target 선택.
   * 우선순위:
   *  1) 아직 resolved 안 된 공개 목표(revealed 포함)
   *  2) 공개 목표 소진 후 미공개 비공개 → 공개 처리 후 활성화
   *  3) 모두 끝났으면 라운드 종료
   */
  private openNextTarget() {
    this.clearAnswerTimer();
    this.state.activeAnswererId = "";
    this.state.answerDeadline = 0;

    const spec = this.puzzle.rounds[this.state.currentRound - 1];

    // 1) 공개된 미해결 목표
    for (let i = 0; i < this.state.currentTargets.length; i++) {
      const t = this.state.currentTargets[i];
      if (!t.resolved && t.digit !== 255) {
        this.activateTarget(i);
        return;
      }
    }

    // 2) 미공개 비공개 공개 처리
    for (let i = 0; i < this.state.currentTargets.length; i++) {
      const t = this.state.currentTargets[i];
      if (!t.resolved && t.hidden && t.digit === 255) {
        const srcT = spec.targets[i];
        t.digit = srcT.digit;
        t.mask.clear();
        for (const b of srcT.mask) t.mask.push(b);
        t.revealed = true;
        this.broadcast("hidden_revealed", { targetIndex: i, digit: srcT.digit });
        void this.logAction(null, "hidden_revealed", { round: this.state.currentRound, targetIndex: i });
        this.activateTarget(i);
        return;
      }
    }

    // 3) 라운드 종료
    this.finishRound();
  }

  private activateTarget(index: number) {
    this.state.activeTargetIndex = index;
    this.state.targetPhase = "open";
    const t = this.state.currentTargets[index];
    t.blacklist.clear();
    this.broadcast("target_opened", {
      round: this.state.currentRound,
      targetIndex: index,
      digit: t.digit,
      hidden: t.hidden,
      revealed: t.revealed,
    });
    this.scheduleBotsForTarget(index);
  }

  /**
   * 각 봇에게 이 target 에 대한 buzz 시도 스케줄 (고수 수준).
   * 300~1200ms 뒤 buzz 시도 — 사람도 더 빠르면 선점 가능.
   * 서버 메모리의 puzzle.solutions 를 참조해 정답을 "알고" 있음.
   */
  private scheduleBotsForTarget(targetIdx: number) {
    const round = this.state.currentRound;
    this.state.players.forEach((p) => {
      if (!isBotUserId(p.userId)) return;
      const botId = p.userId;
      const delay = 300 + Math.floor(Math.random() * 900);
      this.clock.setTimeout(() => {
        if (this.state.phase !== "playing") return;
        if (this.state.currentRound !== round) return;
        if (this.state.activeTargetIndex !== targetIdx) return;
        if (this.state.targetPhase !== "open") return;
        this.botTryBuzz(botId, targetIdx);
      }, delay);
    });
  }

  private botTryBuzz(userId: string, targetIdx: number) {
    if (this.state.targetPhase !== "open") return;
    if (this.state.activeTargetIndex !== targetIdx) return;
    const t = this.state.currentTargets[targetIdx];
    if (!t || t.resolved) return;
    if (t.blacklist.includes(userId)) return;

    // 승인 (handleBuzz 미러)
    this.state.activeAnswererId = userId;
    this.state.targetPhase = "answering";
    this.armAnswerTimer();
    this.broadcast("buzz_won", {
      round: this.state.currentRound,
      targetIndex: targetIdx,
      userId,
      deadline: this.state.answerDeadline,
    });
    void this.logAction(userId, "buzz", {
      round: this.state.currentRound,
      targetIndex: targetIdx,
    });

    // submit 스케줄
    const submitDelay = botThinkDelay(500, 1500);
    this.clock.setTimeout(() => {
      if (this.state.targetPhase !== "answering") return;
      if (this.state.activeAnswererId !== userId) return;
      if (this.state.activeTargetIndex !== targetIdx) return;
      this.botSubmit(userId, targetIdx);
    }, submitDelay);
  }

  private botSubmit(userId: string, targetIdx: number) {
    const player = this.state.players.get(userId);
    if (!player) return;
    const cardCount = this.state.cards.length;
    if (cardCount === 0) return;

    // 고수: 85% 정답(solutions[round][target] 중 랜덤), 15% 오답(랜덤 1~4장) 실수.
    const roundIdx = this.state.currentRound - 1;
    const solutionsForTarget = this.puzzle.solutions?.[roundIdx]?.[targetIdx];
    const haveSolution = Array.isArray(solutionsForTarget) && solutionsForTarget.length > 0;
    const pickCorrect = haveSolution && Math.random() < 0.85;
    let ids: number[];
    if (pickCorrect) {
      const sol = solutionsForTarget![
        Math.floor(Math.random() * solutionsForTarget!.length)
      ];
      ids = [...sol];
    } else {
      // 실수 시뮬: 랜덤 1~4장
      const k = 1 + Math.floor(Math.random() * Math.min(4, cardCount));
      ids = [];
      const pool = Array.from({ length: cardCount }, (_, i) => i);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      for (let i = 0; i < k; i++) ids.push(pool[i]);
    }

    const correct = verifyAnswer(this.puzzle, this.state.currentRound - 1, targetIdx, ids);
    const t = this.state.currentTargets[targetIdx];

    void this.logAction(userId, "submit", {
      round: this.state.currentRound,
      targetIndex: targetIdx,
      cards: [...new Set(ids)].sort((a, b) => a - b),
      correct,
    });

    if (correct) {
      const points = t.hidden ? this.state.hiddenPoints : this.state.correctPoints;
      player.score += points;
      player.correctCount += 1;
      this.broadcast("answer_correct", {
        round: this.state.currentRound,
        targetIndex: targetIdx,
        userId,
        points,
        hidden: t.hidden,
      });
      this.closeTargetResolved(userId);
      return;
    }

    player.wrongCount += 1;
    this.markBlacklistAndReopen(targetIdx, userId, "wrong");
    // 다시 open 되면 봇들이 또 시도할 수 있도록 재스케줄
    if (this.state.targetPhase === "open" && this.state.activeTargetIndex === targetIdx) {
      this.scheduleBotsForTarget(targetIdx);
    }
  }

  private finishRound() {
    this.state.targetPhase = "idle";
    this.state.activeTargetIndex = -1;

    this.broadcast("round_ended", {
      round: this.state.currentRound,
      scoreboard: this.scoreboard(),
    });
    void this.logAction(null, "round_ended", {
      round: this.state.currentRound,
      scoreboard: this.scoreboard(),
    });

    const nextRound = this.state.currentRound + 1;
    this.transitionTimer = this.clock.setTimeout(() => {
      this.startRound(nextRound);
    }, BETWEEN_ROUND_MS);
  }

  private closeTargetResolved(winnerUserId: string | null) {
    if (this.state.activeTargetIndex < 0) return;
    this.clearAnswerTimer();
    const idx = this.state.activeTargetIndex;
    const t = this.state.currentTargets[idx];
    t.resolved = true;
    t.winnerId = winnerUserId ?? "";
    this.state.targetPhase = "resolved";
    this.state.activeAnswererId = "";
    this.state.answerDeadline = 0;

    this.broadcast("target_resolved", {
      round: this.state.currentRound,
      targetIndex: idx,
      digit: t.digit,
      winnerUserId: winnerUserId ?? null,
    });

    this.transitionTimer = this.clock.setTimeout(() => {
      this.openNextTarget();
    }, winnerUserId ? RESOLVED_FLASH_MS : BETWEEN_TARGET_MS);
  }

  private armAnswerTimer() {
    this.clearAnswerTimer();
    const ms = this.state.answerSeconds * 1000;
    const deadline = Date.now() + ms;
    this.state.answerDeadline = deadline;
    this.answerTimer = this.clock.setTimeout(() => {
      this.handleAnswerTimeout();
    }, ms);
  }

  private clearAnswerTimer() {
    this.answerTimer?.clear();
    this.answerTimer = undefined;
  }

  private clearTransitionTimer() {
    this.transitionTimer?.clear();
    this.transitionTimer = undefined;
  }

  private handleAnswerTimeout() {
    if (this.state.targetPhase !== "answering") return;
    const idx = this.state.activeTargetIndex;
    if (idx < 0) return;
    const userId = this.state.activeAnswererId;
    const player = userId ? this.state.players.get(userId) : null;
    if (player) player.wrongCount += 1;
    this.markBlacklistAndReopen(idx, userId, "timeout");
  }

  private markBlacklistAndReopen(targetIdx: number, userId: string, reason: string) {
    const t = this.state.currentTargets[targetIdx];
    if (userId && !t.blacklist.includes(userId)) t.blacklist.push(userId);

    this.broadcast(
      reason === "timeout" ? "answer_timeout" : "answer_wrong",
      { round: this.state.currentRound, targetIndex: targetIdx, userId },
    );
    void this.logAction(userId, reason === "timeout" ? "timeout" : "wrong", {
      round: this.state.currentRound,
      targetIndex: targetIdx,
    });

    // 모든 참가자가 blacklist면 미해결로 close
    const allBlacklisted = this.playerOrder.every((uid) => t.blacklist.includes(uid));
    if (allBlacklisted) {
      this.closeTargetResolved(null);
      return;
    }

    // 다시 open 상태로 전환, activeAnswerer 해제
    this.state.targetPhase = "open";
    this.state.activeAnswererId = "";
    this.state.answerDeadline = 0;
    this.clearAnswerTimer();
  }

  // ------------------------------------------------------------
  // 메시지
  // ------------------------------------------------------------

  private handleBuzz(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("buzz_rejected", { reason: "지금은 버저를 누를 수 없습니다." });
      return;
    }
    if (this.state.targetPhase !== "open") {
      client.send("buzz_rejected", { reason: "지금은 버저를 받을 수 없습니다." });
      return;
    }
    const idx = this.state.activeTargetIndex;
    if (idx < 0) {
      client.send("buzz_rejected", { reason: "활성 목표가 없습니다." });
      return;
    }
    const parsed = parseBuzz(payload);
    if (parsed !== null && parsed !== idx) {
      client.send("buzz_rejected", { reason: "오래된 요청입니다." });
      return;
    }
    const t = this.state.currentTargets[idx];
    if (t.resolved) {
      client.send("buzz_rejected", { reason: "이미 해결된 목표입니다." });
      return;
    }
    if (t.blacklist.includes(userId)) {
      client.send("buzz_rejected", { reason: "이 목표에서 이미 기회를 썼습니다." });
      return;
    }

    // 승인
    this.state.activeAnswererId = userId;
    this.state.targetPhase = "answering";
    this.armAnswerTimer();

    this.broadcast("buzz_won", {
      round: this.state.currentRound,
      targetIndex: idx,
      userId,
      deadline: this.state.answerDeadline,
    });
    void this.logAction(userId, "buzz", {
      round: this.state.currentRound,
      targetIndex: idx,
    });
  }

  private handleSubmit(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("submit_rejected", { reason: "제출할 수 없습니다." });
      return;
    }
    if (this.state.targetPhase !== "answering") {
      client.send("submit_rejected", { reason: "답변 단계가 아닙니다." });
      return;
    }
    if (this.state.activeAnswererId !== userId) {
      client.send("submit_rejected", { reason: "당신에게 답변 권한이 없습니다." });
      return;
    }
    const idx = this.state.activeTargetIndex;
    if (idx < 0) {
      client.send("submit_rejected", { reason: "활성 목표가 없습니다." });
      return;
    }
    const cardIds = parseSubmit(payload);
    if (!cardIds) {
      client.send("submit_rejected", { reason: "제출 형식이 잘못됐습니다." });
      return;
    }
    // 유효성: 중복 제거/범위 확인은 verifyAnswer가 담당
    const player = this.state.players.get(userId);
    if (!player) return;

    const correct = verifyAnswer(this.puzzle, this.state.currentRound - 1, idx, cardIds);
    const t = this.state.currentTargets[idx];

    void this.logAction(userId, "submit", {
      round: this.state.currentRound,
      targetIndex: idx,
      cards: [...new Set(cardIds)].sort((a, b) => a - b),
      correct,
    });

    if (correct) {
      const points = t.hidden ? this.state.hiddenPoints : this.state.correctPoints;
      player.score += points;
      player.correctCount += 1;
      this.broadcast("answer_correct", {
        round: this.state.currentRound,
        targetIndex: idx,
        userId,
        points,
        hidden: t.hidden,
      });
      this.closeTargetResolved(userId);
      return;
    }

    // 오답
    player.wrongCount += 1;
    this.markBlacklistAndReopen(idx, userId, "wrong");
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------

  private async endGame(reason: "complete" | "abandoned") {
    if (this.finalized) return;
    this.finalized = true;
    this.clearAnswerTimer();
    this.clearTransitionTimer();
    this.state.phase = "ended";
    this.state.targetPhase = "idle";
    this.state.activeTargetIndex = -1;

    const rankings = this.rankings();
    const winner = rankings.find((r) => r.rank === 1);
    if (winner) this.state.winnerId = winner.userId;

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings);
    } catch (e) {
      console.error(`[pixel:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[pixel:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", { reason, rankings, pointsAwarded });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  private async persistEnd(
    rankings: Rankings,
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
        payload: {
          correct_count: r.correctCount,
          wrong_count: r.wrongCount,
          session_index: r.sessionIndex,
        },
      };
    });

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: rankings.find((r) => r.rank === 1)?.userId ?? null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[pixel:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error)
        console.error(`[pixel:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) pixel_games final_*
    {
      const final_scores: Record<string, { score: number; correct: number; wrong: number }> = {};
      for (const r of rankings) {
        final_scores[r.userId] = {
          score: r.score,
          correct: r.correctCount,
          wrong: r.wrongCount,
        };
      }
      const { error } = await sb
        .from("pixel_games")
        .update({ final_scores, ended_at: now })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[pixel:${this.roomId}] pixel_games update:`, error.message);
    }

    // 4) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[pixel:${this.roomId}] rooms update:`, error.message);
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
        if (error)
          console.error(`[pixel:${this.roomId}] profiles(${r.user_id}) update:`, error.message);
      }
    }

    console.log(
      `[pixel:${this.roomId}] persist complete players=${n} winner=${rankings.find((r) => r.rank === 1)?.nickname ?? "none"}`,
    );

    return resultRows.map((r) => ({ userId: r.user_id, pointsAwarded: r.points_awarded }));
  }

  // ------------------------------------------------------------
  // 유틸
  // ------------------------------------------------------------

  private rankings(): Rankings {
    const list: Rankings = [];
    this.state.players.forEach((p) => {
      list.push({
        userId: p.userId,
        nickname: p.nickname,
        score: p.score,
        correctCount: p.correctCount,
        wrongCount: p.wrongCount,
        sessionIndex: p.sessionIndex,
        rank: 0,
      });
    });
    // 점수 내림차순 → 동점시 오답 적은 사람 → session index
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
      return a.sessionIndex - b.sessionIndex;
    });
    // 공동 순위(= 완전 동점만 공유. tiebreak=='shared' 기본)
    let rank = 0;
    let prevKey = "__init__";
    list.forEach((r, i) => {
      const key = this.snapshot.tiebreak === "shared" ? `${r.score}` : `${i}`;
      if (key !== prevKey) {
        rank = i + 1;
        prevKey = key;
      }
      r.rank = rank;
    });
    return list;
  }

  private scoreboard(): Array<{ userId: string; score: number; correct: number; wrong: number }> {
    const out: Array<{ userId: string; score: number; correct: number; wrong: number }> = [];
    this.state.players.forEach((p) => {
      out.push({ userId: p.userId, score: p.score, correct: p.correctCount, wrong: p.wrongCount });
    });
    return out;
  }

  private async logAction(
    userId: string | null,
    kind:
      | "round_started"
      | "round_ended"
      | "buzz"
      | "submit"
      | "wrong"
      | "timeout"
      | "hidden_revealed",
    payload: Record<string, unknown>,
  ) {
    const sb = getServiceClient();
    const seq = this.actionSeq++;
    const { error } = await sb.from("pixel_actions").insert({
      session_id: this.state.sessionId,
      round_index: this.state.currentRound,
      action_seq: seq,
      user_id: userId,
      action_kind: kind,
      payload,
    });
    if (error) {
      console.error(`[pixel:${this.roomId}] pixel_actions insert:`, error.message);
    }
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parseBuzz(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.targetIndex !== "number") return null;
  return Math.floor(p.targetIndex);
}

function parseSubmit(payload: unknown): number[] | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const raw = p.cardIds;
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const f = Math.floor(v);
    if (f < 0 || f > 255) return null;
    out.push(f);
  }
  if (out.length === 0 || out.length > 20) return null;
  return out;
}
