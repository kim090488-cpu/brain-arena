import { Client, Delayed, Room } from "colyseus";
import { CubeCountPlayerState, CubeCountState } from "./schema/CubeCountState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { isBotUserId, loadBotProfiles } from "../lib/bot";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import {
  DEFAULT_TOTAL_STAGES,
  flattenMap,
  generateMap,
  lockSecondsFor,
  makeRandomSeed,
  totalCubes,
} from "./rules/map";

type CreateOptions = {
  gameId: string;
};

type JoinOptions = {
  token: string;
};

const MAX_PLAYERS = 4;
const STAGE_SECONDS = 90;
const STAGE_END_DELAY_MS = 3000;

type Rankings = Array<{
  userId: string;
  nickname: string;
  score: number;
  sessionIndex: number;
  rank: number;
}>;

/**
 * 큐브 세기 룸(cubecount_v1).
 * 흐름: waiting → (전원 join) → playing(스테이지 1~N 반복) → ended.
 *
 * 설계 노트:
 *   - 서버가 generateMap으로 heightmap/correct를 계산. 클라엔 heightmap(flat)만 broadcast.
 *   - 오답 시 해당 플레이어만 N초 입력 잠금. 다른 플레이어는 계속 시도 가능.
 *   - 정답 시 즉시 그 스테이지 종료(winner에게 +1점), 3초 뒤 다음 스테이지.
 *   - 90초 내 아무도 못 맞히면 winnerIndex=-1 로 종료, 전원 0점.
 */
export class CubeCountRoom extends Room<CubeCountState> {
  state = new CubeCountState();
  maxClients = MAX_PLAYERS;
  autoDispose = true;

  private playerOrder: string[] = [];
  private stageTimer?: Delayed;
  private stageEndTimer?: Delayed;
  private correctAnswer = 0;
  private started = false;
  private finalized = false;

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
    if (session.game_type !== "cubecount_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.totalStages = DEFAULT_TOTAL_STAGES;
    this.state.stageSeconds = STAGE_SECONDS;
    this.state.seedBase = makeRandomSeed();

    this.playerOrder = (session.player_order ?? []) as string[];
    this.state.expectedPlayers = this.playerOrder.length;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    const { error: cgErr } = await sb.from("cubecount_games").insert({
      session_id: session.id,
      total_stages: this.state.totalStages,
      stage_seconds: STAGE_SECONDS,
      seed_base: this.state.seedBase,
      max_players: this.playerOrder.length,
    });
    if (cgErr) {
      if (cgErr.code === "23505") {
        console.warn(
          `[cubecount:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[cubecount:${this.roomId}] cubecount_games insert failed:`, cgErr.message);
    }

    this.onMessage("ping", (client) => client.send("pong", { ts: Date.now() }));
    this.onMessage("guess", (client, payload) => this.handleGuess(client, payload));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(`[cubecount:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    await this.autoJoinBots();

    console.log(
      `[cubecount:${this.roomId}] created session=${session.id} players=${this.playerOrder.length} seed=${this.state.seedBase}`,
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
      const p = new CubeCountPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      this.state.players.set(botId, p);
      console.log(
        `[cubecount:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startStage(1);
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

    const p = new CubeCountPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[cubecount:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startStage(1);
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(
      `[cubecount:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[cubecount:${this.roomId}] reconnection timeout ${p.nickname}`);
    }
  }

  onDispose() {
    this.clearStageTimer();
    this.clearStageEndTimer();
    console.log(`[cubecount:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[cubecount:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[cubecount:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 흐름
  // ------------------------------------------------------------

  private startStage(stage: number) {
    this.clearStageEndTimer();

    if (stage > this.state.totalStages) {
      void this.endGame("complete");
      return;
    }

    const map = generateMap(this.state.seedBase, stage);
    const { size, flat } = flattenMap(map);
    this.correctAnswer = totalCubes(map);

    this.state.phase = "playing";
    this.state.stage = stage;
    this.state.heightmapSize = size;
    this.state.heightmap.clear();
    for (const h of flat) this.state.heightmap.push(h);

    this.state.lastWinnerIndex = -1;
    this.state.lastCorrect = 0;
    // lockUntil 초기화 (스테이지 넘어가면 잠금 해제)
    this.state.players.forEach((p) => {
      p.lockUntil = 0;
    });

    const now = Date.now();
    this.state.stageStartedAt = now;
    this.state.stageDeadline = now + STAGE_SECONDS * 1000;

    this.armStageTimer();

    this.broadcast("stage_started", {
      stage,
      totalStages: this.state.totalStages,
      size,
      deadline: this.state.stageDeadline,
    });
    console.log(
      `[cubecount:${this.roomId}] stage ${stage}/${this.state.totalStages} correct=${this.correctAnswer} size=${size}`,
    );
    this.scheduleBotsForStage(stage);
  }

  /**
   * 각 봇에게 이 스테이지에 1회 guess 시도 스케줄 (고수 수준).
   * 95% 정답 / 5% 소폭 오답(±1). 지연 2~6초 → 빠른 사람은 여전히 선승 가능.
   * 서버 메모리의 correctAnswer 에 직접 접근 (공정성 확인은 봇 봇만 해당).
   */
  private scheduleBotsForStage(stage: number) {
    this.state.players.forEach((p) => {
      if (!isBotUserId(p.userId)) return;
      const botId = p.userId;
      const delay = 2000 + Math.floor(Math.random() * 4000);
      this.clock.setTimeout(() => {
        if (this.state.phase !== "playing") return;
        if (this.state.stage !== stage) return;
        const player = this.state.players.get(botId);
        if (!player) return;
        if (player.lockUntil > Date.now()) return;
        // 고수: 95% 정답, 5% 단순 실수(±1).
        const correct = Math.random() < 0.95;
        let value: number;
        if (correct) {
          value = this.correctAnswer;
        } else {
          const slip = Math.random() < 0.5 ? -1 : 1;
          value = Math.max(0, this.correctAnswer + slip);
        }
        this.botGuess(botId, value);
      }, delay);
    });
  }

  /** 봇 guess: handleGuess 의 서버-사이드 미러. client.send 없이. */
  private botGuess(userId: string, value: number) {
    if (this.state.phase !== "playing") return;
    const player = this.state.players.get(userId);
    if (!player) return;
    const now = Date.now();
    if (player.lockUntil > now) return;
    if (value === this.correctAnswer) {
      this.finishStage(userId);
      return;
    }
    const lockSec = lockSecondsFor(this.state.stage);
    player.lockUntil = now + lockSec * 1000;
    this.broadcast("player_wrong", {
      userId,
      sessionIndex: player.sessionIndex,
      lockUntil: player.lockUntil,
    });
  }

  private finishStage(winnerUserId: string | null) {
    if (this.state.phase !== "playing") return;
    this.clearStageTimer();

    const stage = this.state.stage;
    this.state.lastStage = stage;
    this.state.lastCorrect = this.correctAnswer;
    this.state.phase = "stage_end";

    let winnerIndex = -1;
    if (winnerUserId) {
      const w = this.state.players.get(winnerUserId);
      if (w) {
        w.score += 1;
        winnerIndex = w.sessionIndex;
      }
    }
    this.state.lastWinnerIndex = winnerIndex;

    this.broadcast("stage_ended", {
      stage,
      correct: this.correctAnswer,
      winnerUserId: winnerUserId ?? null,
      winnerIndex,
    });

    void this.logStage(stage, winnerUserId);

    this.stageEndTimer = this.clock.setTimeout(() => {
      this.startStage(stage + 1);
    }, STAGE_END_DELAY_MS);
  }

  private armStageTimer() {
    this.clearStageTimer();
    this.stageTimer = this.clock.setTimeout(() => {
      this.handleStageTimeout();
    }, STAGE_SECONDS * 1000);
  }

  private clearStageTimer() {
    this.stageTimer?.clear();
    this.stageTimer = undefined;
  }

  private clearStageEndTimer() {
    this.stageEndTimer?.clear();
    this.stageEndTimer = undefined;
  }

  private handleStageTimeout() {
    if (this.state.phase !== "playing") return;
    // 아무도 정답 못 맞힘 → 전원 0점, 다음 스테이지
    this.finishStage(null);
  }

  // ------------------------------------------------------------
  // 메시지 핸들러
  // ------------------------------------------------------------

  private handleGuess(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("guess_rejected", { reason: "지금은 입력할 수 없습니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player) return;

    const now = Date.now();
    if (player.lockUntil > now) {
      client.send("guess_rejected", {
        reason: "잠금 중입니다.",
        remainMs: player.lockUntil - now,
      });
      return;
    }

    const value = parseGuess(payload);
    if (value === null) {
      client.send("guess_rejected", { reason: "숫자가 아닙니다." });
      return;
    }

    if (value === this.correctAnswer) {
      this.finishStage(userId);
      return;
    }

    // 오답 → lock
    const lockSec = lockSecondsFor(this.state.stage);
    player.lockUntil = now + lockSec * 1000;
    client.send("guess_wrong", {
      lockSeconds: lockSec,
      lockUntil: player.lockUntil,
    });
    this.broadcast(
      "player_wrong",
      { userId, sessionIndex: player.sessionIndex, lockUntil: player.lockUntil },
    );
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------

  private async endGame(reason: "complete" | "abandoned") {
    if (this.finalized) return;
    this.finalized = true;
    this.clearStageTimer();
    this.clearStageEndTimer();
    this.state.phase = "ended";

    const rankings = this.rankings();
    const winner = rankings.find((r) => r.rank === 1);
    if (winner) this.state.winnerId = winner.userId;

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings);
    } catch (e) {
      console.error(`[cubecount:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[cubecount:${this.roomId}] auto-resolve failed:`, e),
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
        payload: { session_index: r.sessionIndex },
      };
    });

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: rankings.find((r) => r.rank === 1)?.userId ?? null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[cubecount:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error)
        console.error(`[cubecount:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) cubecount_games final_*
    {
      const final_scores: Record<string, { score: number }> = {};
      for (const r of rankings) final_scores[r.userId] = { score: r.score };
      const { error } = await sb
        .from("cubecount_games")
        .update({ final_scores })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[cubecount:${this.roomId}] cubecount_games update:`, error.message);
    }

    // 4) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[cubecount:${this.roomId}] rooms update:`, error.message);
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
          console.error(`[cubecount:${this.roomId}] profiles(${r.user_id}) update:`, error.message);
      }
    }

    console.log(
      `[cubecount:${this.roomId}] persist complete players=${n} winner=${rankings.find((r) => r.rank === 1)?.nickname ?? "none"}`,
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
        sessionIndex: p.sessionIndex,
        rank: 0,
      });
    });
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.sessionIndex - b.sessionIndex;
    });
    let rank = 0;
    let prevScore = Number.POSITIVE_INFINITY;
    list.forEach((r, i) => {
      if (r.score < prevScore) {
        rank = i + 1;
        prevScore = r.score;
      }
      r.rank = rank;
    });
    return list;
  }

  private async logStage(stage: number, winnerUserId: string | null) {
    const sb = getServiceClient();
    const { error } = await sb.from("cubecount_rounds").insert({
      session_id: this.state.sessionId,
      stage,
      correct_answer: this.correctAnswer,
      winner_user_id: winnerUserId,
    });
    if (error) {
      console.error(`[cubecount:${this.roomId}] cubecount_rounds insert:`, error.message);
    }
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parseGuess(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const raw = p.value;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  const v = Math.floor(n);
  if (v < 0 || v > 9999) return null;
  return v;
}
