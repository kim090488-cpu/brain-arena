import { Client, Delayed, Room } from "colyseus";
import {
  ArcheryCellState,
  ArcheryPlayerState,
  ArcheryState,
} from "./schema/ArcheryState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { isBotUserId, loadBotProfiles } from "../lib/bot";
import { validateFormula } from "../lib/formula/validator";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, isPracticeSession, pointsForRank } from "../lib/tournament/scoring";
import { generateBoard, RING_POINTS, RING_SIZES, type TargetBoard } from "./rules/target";
import { offsetOf, totalScore, type Ownership, type Team } from "./rules/bonus";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type RulesSnapshot = {
  mode: "1v1";
  target_score: number;
  total_rounds: number;
  card_select_seconds: number;
  round_seconds: number;
  wrong_lock_seconds: number;
  use_all_four: boolean;
};

const REVEAL_FLASH_MS = 2000;
const ROUND_END_FLASH_MS = 2500;

type Rankings = Array<{
  userId: string;
  nickname: string;
  side: Team;
  teamIndex: number;
  rank: number;
}>;

/**
 * 수식 양궁 룸(archery_v1).
 *
 * 흐름:
 *   waiting → card_select(20s) → reveal(2s) → battle(3m) → round_end(2.5s) → next or ended
 *
 * 보안:
 *   - pick_cards 메시지로 받은 숫자는 private 서버 메모리에만.
 *   - reveal 페이즈 시작 시 revealedCards state에 한꺼번에 공개.
 *   - 각 셀 claim은 Node.js 이벤트 루프 단일 스레드라 onMessage 안에서 원자적.
 *   - 2v2 팀 채팅/aim은 같은 팀 클라이언트에게만 send.
 */
export class ArcheryRoom extends Room<ArcheryState> {
  state = new ArcheryState();
  maxClients = 4;
  autoDispose = true;

  private playerOrder: string[] = [];
  private snapshot!: RulesSnapshot;
  private board!: TargetBoard;
  /** 서버 메모리 전용: 각 플레이어가 이번 라운드에 비공개로 선택한 카드들. */
  private pendingCards: Record<string, number[]> = {};
  private phaseTimer?: Delayed;
  private transitionTimer?: Delayed;
  private started = false;
  private finalized = false;
  private actionSeq = 0;
  private claimHistory: Array<{
    round: number;
    userId: string;
    side: Team;
    ring: number;
    index: number;
    value: number;
    formula: string;
  }> = [];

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
    if (session.game_type !== "archery_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    const playerCount = this.playerOrder.length;
    if (playerCount !== 2) {
      throw new Error(`archery requires exactly 2 players, got ${playerCount}`);
    }

    // archery_rules 1v1만 지원 (2v2 제거됨)
    const { data: rules } = await sb
      .from("archery_rules")
      .select("*")
      .eq("mode", "1v1")
      .maybeSingle();

    const snapshot: RulesSnapshot = {
      mode: "1v1",
      target_score: rules?.target_score ?? 25,
      total_rounds: rules?.total_rounds ?? 6,
      card_select_seconds: rules?.card_select_seconds ?? 20,
      round_seconds: rules?.round_seconds ?? 180,
      wrong_lock_seconds: rules?.wrong_lock_seconds ?? 10,
      use_all_four: rules?.use_all_four ?? false,
    };
    this.snapshot = snapshot;

    // 과녁 생성
    const seed = ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    this.board = generateBoard(seed);

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.mode = "1v1";
    this.state.totalRounds = snapshot.total_rounds;
    this.state.targetScore = snapshot.target_score;
    this.state.cardSelectSeconds = snapshot.card_select_seconds;
    this.state.roundSeconds = snapshot.round_seconds;
    this.state.wrongLockSeconds = snapshot.wrong_lock_seconds;
    this.state.useAllFour = snapshot.use_all_four;
    this.state.boardSeed = seed;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    // 셀 state 채우기
    for (const c of this.board.cells) {
      const cs = new ArcheryCellState();
      cs.ring = c.ring;
      cs.index = c.index;
      cs.value = c.value;
      this.state.cells.push(cs);
    }

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    const { error: agErr } = await sb.from("archery_games").insert({
      session_id: session.id,
      mode: "1v1",
      seed,
      rules_snapshot: snapshot,
      targets: this.board.cells,
    });
    if (agErr) {
      if (agErr.code === "23505") {
        console.warn(
          `[archery:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[archery:${this.roomId}] archery_games insert failed:`, agErr.message);
    }

    this.onMessage("ping", (c) => c.send("pong", { ts: Date.now() }));
    this.onMessage("pick_cards", (c, p) => this.handlePickCards(c, p));
    this.onMessage("submit", (c, p) => this.handleSubmit(c, p));
    this.onMessage("pass", (c, _p) => this.handlePass(c));
    this.onMessage("rematch", (c, _p) => this.handleRematch(c));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(
        `[archery:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`,
      );
      // 1v1: 즉시 상대 side 승으로 종료
      if (this.state.phase !== "ended") {
        const forfeitSide = p.side as Team;
        void this.endGame("forfeit", forfeitSide === "a" ? "b" : "a");
      }
    });

    await this.autoJoinBots();

    console.log(
      `[archery:${this.roomId}] created session=${session.id} 1v1 seed=${seed}`,
    );
  }

  /** player_order 중 봇 user_id 를 state.players 에 등록. */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const side: Team = idx === 0 ? "a" : "b";
      const p = new ArcheryPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.side = side;
      p.teamIndex = 0;
      p.connected = true;
      p.needCardCount = 2;
      const deck = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
      for (const n of deck) p.remainingCards.push(n);
      this.state.players.set(botId, p);
      this.pendingCards[botId] = [];
      console.log(
        `[archery:${this.roomId}] bot joined ${p.nickname} side=${side}`,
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

    // 1v1 전용: player_order=[a, b]
    const side: Team = idx === 0 ? "a" : "b";

    const p = new ArcheryPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.side = side;
    p.teamIndex = 0;
    p.connected = true;
    p.needCardCount = 2;

    // 카드 분배: 1~6 × 2세트 = 12장
    const deck = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
    for (const n of deck) p.remainingCards.push(n);

    this.state.players.set(auth.userId, p);
    this.pendingCards[auth.userId] = [];

    console.log(
      `[archery:${this.roomId}] join ${p.nickname} side=${side} total=${this.state.players.size}/2`,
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
      `[archery:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[archery:${this.roomId}] reconnection timeout ${p.nickname} → forfeit`);
      if (this.state.phase !== "ended") {
        const forfeitSide = p.side as Team;
        void this.endGame("forfeit", forfeitSide === "a" ? "b" : "a");
      }
    }
  }

  onDispose() {
    this.clearPhaseTimer();
    this.clearTransitionTimer();
    console.log(`[archery:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[archery:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[archery:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 흐름
  // ------------------------------------------------------------

  private startRound(round: number) {
    this.clearPhaseTimer();
    this.clearTransitionTimer();

    if (round > this.state.totalRounds) {
      const winnerSide = this.computeWinnerSideByScore();
      void this.endGame("rounds_done", winnerSide);
      return;
    }

    this.state.phase = "card_select";
    this.state.currentRound = round;
    this.state.revealedCards.clear();
    this.state.players.forEach((p) => {
      p.selectedCount = 0;
      p.passed = false;
      p.wrongLockUntil = 0;
      this.pendingCards[p.userId] = [];
    });
    this.armPhaseTimer(this.state.cardSelectSeconds);

    this.broadcast("round_started", {
      round,
      totalRounds: this.state.totalRounds,
      phaseDeadline: this.state.phaseDeadline,
    });
    void this.logAction(null, "round_started", { round });
    this.scheduleBotsPickCards(round);
  }

  /** card_select 단계에서 봇은 remainingCards 중 앞 2장 선택. 3~6초 지연. */
  private scheduleBotsPickCards(round: number) {
    this.state.players.forEach((p) => {
      if (!isBotUserId(p.userId)) return;
      const botId = p.userId;
      const delay = 3000 + Math.floor(Math.random() * 3000);
      this.clock.setTimeout(() => {
        if (this.state.phase !== "card_select") return;
        if (this.state.currentRound !== round) return;
        const player = this.state.players.get(botId);
        if (!player) return;
        if (player.selectedCount >= player.needCardCount) return;
        const need = player.needCardCount;
        const remain = [...player.remainingCards];
        if (remain.length < need) return;
        const picked = remain.slice(0, need);
        this.pendingCards[botId] = picked;
        player.selectedCount = picked.length;
        void this.logAction(botId, "pick_cards", { round });
        const done = [...this.state.players.values()].every(
          (pp) => pp.selectedCount === pp.needCardCount,
        );
        if (done) this.revealCards();
      }, delay);
    });
  }

  private revealCards() {
    this.clearPhaseTimer();
    this.state.phase = "reveal";
    // 모든 플레이어의 pendingCards를 수합 → revealedCards
    const combined: number[] = [];
    this.state.players.forEach((p) => {
      const cards = this.pendingCards[p.userId] ?? [];
      for (const c of cards) combined.push(c);
      // remainingCards에서 제거
      for (const c of cards) {
        const idx = p.remainingCards.indexOf(c);
        if (idx >= 0) p.remainingCards.splice(idx, 1);
      }
      p.selectedCount = 0;
      this.pendingCards[p.userId] = [];
    });
    this.state.revealedCards.clear();
    for (const c of combined) this.state.revealedCards.push(c);

    this.broadcast("cards_revealed", {
      round: this.state.currentRound,
      cards: combined,
    });
    void this.logAction(null, "cards_revealed", { round: this.state.currentRound, cards: combined });

    this.transitionTimer = this.clock.setTimeout(() => this.startBattle(), REVEAL_FLASH_MS);
  }

  private startBattle() {
    this.state.phase = "battle";
    this.state.players.forEach((p) => {
      p.wrongLockUntil = 0;
      p.passed = false;
    });
    this.armPhaseTimer(this.state.roundSeconds);
    this.broadcast("battle_started", {
      round: this.state.currentRound,
      phaseDeadline: this.state.phaseDeadline,
      cards: [...this.state.revealedCards],
    });
    this.scheduleBotsBattle(this.state.currentRound);
  }

  /** battle 단계: 봇이 3~10초 간격으로 랜덤 수식 시도. 라운드 바뀌면 중단. */
  private scheduleBotsBattle(round: number) {
    this.state.players.forEach((p) => {
      if (!isBotUserId(p.userId)) return;
      const botId = p.userId;
      const tick = () => {
        if (this.state.phase !== "battle") return;
        if (this.state.currentRound !== round) return;
        const player = this.state.players.get(botId);
        if (!player || player.passed) return;
        const now = Date.now();
        if (player.wrongLockUntil > now) {
          const wait = player.wrongLockUntil - now + 500;
          this.clock.setTimeout(tick, wait);
          return;
        }
        this.botBattleAttempt(botId);
        // 다음 시도
        this.clock.setTimeout(tick, 3000 + Math.floor(Math.random() * 7000));
      };
      this.clock.setTimeout(tick, 3000 + Math.floor(Math.random() * 7000));
    });
  }

  /**
   * 봇 전투 시도 (고수 수준).
   *
   * 알고리즘:
   *   1) revealedCards 4장 중 서로 다른 2장을 모두 조합해 +,-,*,/,^ 로 가능한 값 집합 구성.
   *   2) 빈 셀 중 cell.value 가 해당 값에 매칭되는 후보 셀 전부 수집.
   *   3) 랭킹: (ring 점수) desc → (같은 링 자기팀 인접 2+면 보너스 potential +3) → 타이브레이크.
   *   4) 최고 셀 1곳에 가장 간결한 수식 1개를 제출.
   *   5) 매칭 실패 시 pass (아무 것도 안 함).
   */
  private botBattleAttempt(userId: string) {
    const player = this.state.players.get(userId);
    if (!player) return;
    if (this.state.phase !== "battle") return;
    const now = Date.now();
    if (player.wrongLockUntil > now) return;
    const allowedNumbers = [...this.state.revealedCards];
    if (allowedNumbers.length < 2) return;

    const emptyCells = this.state.cells.filter((c) => !c.owner);
    if (emptyCells.length === 0) return;

    // (A) 모든 2-숫자 수식 열거 → 값 → 가장 간결한 formula.
    type Candidate = { formula: string; value: bigint };
    const valueMap = new Map<string, Candidate>();
    const push = (val: bigint, formula: string) => {
      const key = val.toString();
      if (!valueMap.has(key)) valueMap.set(key, { formula, value: val });
    };
    const n = allowedNumbers.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const a = allowedNumbers[i];
        const b = allowedNumbers[j];
        const bigA = BigInt(a);
        const bigB = BigInt(b);
        push(bigA + bigB, `${a}+${b}`);
        push(bigA * bigB, `${a}*${b}`);
        push(bigA - bigB, `${a}-${b}`);
        if (b !== 0 && bigA % bigB === 0n) push(bigA / bigB, `${a}/${b}`);
        // 거듭제곱: a^b (작은 지수만 — 1~6 범위면 어차피 작음)
        if (b >= 0 && b <= 6 && a >= 0 && a <= 12) {
          let pw = 1n;
          for (let k = 0; k < b; k++) pw *= bigA;
          push(pw, `${a}^${b}`);
        }
      }
    }

    if (valueMap.size === 0) return;

    // (B) 후보 셀 수집: value 매칭되는 빈 셀.
    type Cand = {
      cell: (typeof emptyCells)[number];
      formula: string;
      score: number; // ring point + bonus potential
    };
    const myTeam = player.side as Team;
    const cands: Cand[] = [];

    // 같은 링에서 자기팀이 가진 셀 인덱스들 (인접 보너스 potential 계산용)
    const ownIndicesByRing = new Map<number, Set<number>>();
    for (const c of this.state.cells) {
      if (c.owner === myTeam) {
        if (!ownIndicesByRing.has(c.ring)) ownIndicesByRing.set(c.ring, new Set());
        ownIndicesByRing.get(c.ring)!.add(c.index);
      }
    }

    for (const cell of emptyCells) {
      const hit = valueMap.get(BigInt(cell.value).toString());
      if (!hit) continue;
      let score = RING_POINTS[cell.ring] ?? 1;
      // 인접 보너스 potential: 같은 링에서 자기팀 셀이 index±1,±2 안에 2+개 있으면 +3.
      const ringSize = [12, 10, 8, 6, 4][cell.ring] ?? 12;
      const owned = ownIndicesByRing.get(cell.ring);
      if (owned && owned.size > 0) {
        let nearby = 0;
        for (let d = -2; d <= 2; d++) {
          if (d === 0) continue;
          const idx = ((cell.index + d) % ringSize + ringSize) % ringSize;
          if (owned.has(idx)) nearby += 1;
        }
        if (nearby >= 2) score += 3;
      }
      cands.push({ cell, formula: hit.formula, score });
    }

    if (cands.length === 0) return;
    // (C) 랭킹 — 가치 높은 셀 우선. 동점 랜덤.
    cands.sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      return Math.random() - 0.5;
    });

    // (D) 최고 후보 제출. validateFormula 로 최종 확인 (useAllFour 옵션 충족 보장).
    for (const cand of cands) {
      const v = validateFormula(cand.formula, {
        allowedNumbers,
        requireAllNumbersUsed: this.state.useAllFour,
      });
      if (!v.ok) continue;
      if (!v.value.isInteger()) continue;
      if (v.value.n !== BigInt(cand.cell.value)) continue;
      const targetCell = cand.cell;
      if (targetCell.owner) continue;

      // claim
      targetCell.owner = player.side;
      targetCell.ownerUserId = userId;
      targetCell.formula = v.normalized;
      targetCell.claimedAt = now;

      const own = this.ownership();
      const { a: sA, b: sB, bonuses } = totalScore(own, RING_POINTS);
      this.state.scoreA = Math.min(255, sA);
      this.state.scoreB = Math.min(255, sB);
      this.state.cells.forEach((c) => (c.bonus = false));
      for (const bn of bonuses) {
        for (const i of bn.indices) {
          const idx = offsetOf(bn.ring) + i;
          const t = this.state.cells[idx];
          if (t) t.bonus = true;
        }
      }
      this.claimHistory.push({
        round: this.state.currentRound,
        userId,
        side: player.side as Team,
        ring: targetCell.ring,
        index: targetCell.index,
        value: targetCell.value,
        formula: v.normalized,
      });
      void this.logAction(userId, "submit", {
        round: this.state.currentRound,
        ring: targetCell.ring,
        index: targetCell.index,
        formula: v.normalized,
        ok: true,
        reason: "ok",
      });
      this.broadcast("claim", {
        round: this.state.currentRound,
        ring: targetCell.ring,
        index: targetCell.index,
        value: targetCell.value,
        side: player.side,
        userId,
        formula: v.normalized,
        scoreA: this.state.scoreA,
        scoreB: this.state.scoreB,
        bonuses,
      });
      if (this.state.scoreA >= this.state.targetScore) {
        void this.endGame("target_score", "a");
        return;
      }
      if (this.state.scoreB >= this.state.targetScore) {
        void this.endGame("target_score", "b");
        return;
      }
      return;
    }
    // 매칭 실패 → pass
  }

  private endRound() {
    this.clearPhaseTimer();
    this.state.phase = "round_end";
    this.broadcast("round_ended", {
      round: this.state.currentRound,
      scoreA: this.state.scoreA,
      scoreB: this.state.scoreB,
    });
    void this.logAction(null, "round_ended", {
      round: this.state.currentRound,
      scoreA: this.state.scoreA,
      scoreB: this.state.scoreB,
    });
    const nextRound = this.state.currentRound + 1;
    this.transitionTimer = this.clock.setTimeout(() => this.startRound(nextRound), ROUND_END_FLASH_MS);
  }

  private armPhaseTimer(seconds: number) {
    this.clearPhaseTimer();
    const now = Date.now();
    this.state.phaseStartedAt = now;
    this.state.phaseDeadline = now + seconds * 1000;
    this.phaseTimer = this.clock.setTimeout(() => this.handlePhaseTimeout(), seconds * 1000);
  }
  private clearPhaseTimer() {
    this.phaseTimer?.clear();
    this.phaseTimer = undefined;
  }
  private clearTransitionTimer() {
    this.transitionTimer?.clear();
    this.transitionTimer = undefined;
  }

  private handlePhaseTimeout() {
    if (this.state.phase === "card_select") {
      // 미제출 플레이어는 랜덤으로 자동 선택
      this.state.players.forEach((p) => {
        const need = p.needCardCount;
        const pending = this.pendingCards[p.userId] ?? [];
        if (pending.length >= need) return;
        const remain = [...p.remainingCards].filter((c) => !pending.includes(c));
        // Fisher-Yates 섞기 후 앞에서 need-pending만큼
        for (let i = remain.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [remain[i], remain[j]] = [remain[j], remain[i]];
        }
        while (pending.length < need) {
          const next = remain.shift();
          if (next === undefined) break;
          pending.push(next);
        }
        this.pendingCards[p.userId] = pending;
        p.selectedCount = pending.length;
      });
      this.revealCards();
      return;
    }
    if (this.state.phase === "battle") {
      this.endRound();
      return;
    }
  }

  // ------------------------------------------------------------
  // 메시지
  // ------------------------------------------------------------

  private handlePickCards(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const player = this.state.players.get(userId);
    if (!player) return;
    if (this.state.phase !== "card_select") {
      client.send("pick_rejected", { reason: "지금은 카드 선택 단계가 아닙니다." });
      return;
    }
    const cards = parsePickCards(payload);
    if (!cards) {
      client.send("pick_rejected", { reason: "카드 입력 형식이 잘못됐습니다." });
      return;
    }
    if (cards.length !== player.needCardCount) {
      client.send("pick_rejected", { reason: `카드를 정확히 ${player.needCardCount}장 선택해야 합니다.` });
      return;
    }
    // 중복 자체는 remaining에 같은 숫자가 여러 장 있을 수 있어 OK. 단, 손패에서 뺄 수 있어야 함.
    const remain = [...player.remainingCards];
    for (const c of cards) {
      const idx = remain.indexOf(c);
      if (idx < 0) {
        client.send("pick_rejected", { reason: `손에 없는 카드가 포함됐습니다: ${c}` });
        return;
      }
      remain.splice(idx, 1);
    }
    this.pendingCards[userId] = cards;
    player.selectedCount = cards.length;

    void this.logAction(userId, "pick_cards", { round: this.state.currentRound });

    // 전원 선택 완료 → reveal
    const done = [...this.state.players.values()].every(
      (p) => p.selectedCount === p.needCardCount,
    );
    if (done) this.revealCards();
  }

  private handleSubmit(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const player = this.state.players.get(userId);
    if (!player) return;
    if (this.state.phase !== "battle") {
      client.send("submit_rejected", { reason: "지금은 제출 단계가 아닙니다." });
      return;
    }
    const now = Date.now();
    if (player.wrongLockUntil > now) {
      client.send("submit_rejected", {
        reason: "오답 잠금 중입니다.",
        remainMs: player.wrongLockUntil - now,
      });
      return;
    }
    const parsed = parseSubmit(payload);
    if (!parsed) {
      client.send("submit_rejected", { reason: "제출 형식이 잘못됐습니다." });
      return;
    }
    const { ring, index, formula } = parsed;
    const cell = this.state.cells.find((c) => c.ring === ring && c.index === index);
    if (!cell) {
      client.send("submit_rejected", { reason: "존재하지 않는 타깃입니다." });
      return;
    }
    if (cell.owner) {
      client.send("submit_rejected", { reason: "이미 차지된 타깃입니다." });
      return;
    }

    const allowedNumbers = [...this.state.revealedCards];
    const v = validateFormula(formula, {
      allowedNumbers,
      requireAllNumbersUsed: this.state.useAllFour,
    });

    void this.logAction(userId, "submit", {
      round: this.state.currentRound,
      ring,
      index,
      formula,
      ok: v.ok,
      reason: v.ok ? "ok" : v.reason,
    });

    if (!v.ok) {
      player.wrongLockUntil = now + this.state.wrongLockSeconds * 1000;
      client.send("submit_wrong", { reason: v.reason, code: v.code, lockMs: this.state.wrongLockSeconds * 1000 });
      return;
    }

    // 결과가 타깃과 같은 양의 정수인가
    if (!v.value.isInteger() || v.value.n !== BigInt(cell.value)) {
      player.wrongLockUntil = now + this.state.wrongLockSeconds * 1000;
      client.send("submit_wrong", {
        reason: `결과가 ${v.value.toString()} — 타깃 ${cell.value}이 아닙니다.`,
        code: "not_target",
        lockMs: this.state.wrongLockSeconds * 1000,
      });
      return;
    }

    // atomic claim (node 이벤트 루프 단일 스레드)
    if (cell.owner) {
      client.send("submit_rejected", { reason: "직전에 상대가 먼저 차지했습니다." });
      return;
    }
    cell.owner = player.side;
    cell.ownerUserId = userId;
    cell.formula = v.normalized;
    cell.claimedAt = now;

    // 점수 재계산 (전체 보너스 반영)
    const own = this.ownership();
    const { a, b, bonuses } = totalScore(own, RING_POINTS);
    this.state.scoreA = Math.min(255, a);
    this.state.scoreB = Math.min(255, b);
    // 보너스 셀에 marker
    this.state.cells.forEach((c) => (c.bonus = false));
    for (const bn of bonuses) {
      for (const i of bn.indices) {
        const idx = offsetOf(bn.ring) + i;
        const target = this.state.cells[idx];
        if (target) target.bonus = true;
      }
    }

    this.claimHistory.push({
      round: this.state.currentRound,
      userId,
      side: player.side as Team,
      ring,
      index,
      value: cell.value,
      formula: v.normalized,
    });

    this.broadcast("claim", {
      round: this.state.currentRound,
      ring,
      index,
      value: cell.value,
      side: player.side,
      userId,
      formula: v.normalized,
      scoreA: this.state.scoreA,
      scoreB: this.state.scoreB,
      bonuses,
    });

    // 25점 즉시 승리 체크
    if (this.state.scoreA >= this.state.targetScore) {
      void this.endGame("target_score", "a");
      return;
    }
    if (this.state.scoreB >= this.state.targetScore) {
      void this.endGame("target_score", "b");
      return;
    }
  }

  private handlePass(client: Client) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const player = this.state.players.get(userId);
    if (!player) return;
    if (this.state.phase !== "battle") return;
    player.passed = true;
    this.broadcast("player_passed", { userId, side: player.side });

    // 양 팀 모두 "한 명이라도 패스"면 종료? 룰: "양 팀이 모두 패스를 누르면 라운드 종료".
    // 팀 단위: 팀 멤버 전원이 패스해야 팀 패스. 그리고 양 팀 모두 패스해야.
    const teamAllPassed = (side: Team) => {
      const members = [...this.state.players.values()].filter((p) => p.side === side);
      if (members.length === 0) return false;
      return members.every((m) => m.passed);
    };
    if (teamAllPassed("a") && teamAllPassed("b")) {
      this.endRound();
    }
  }

  private handleRematch(client: Client) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "ended") return;
    const player = this.state.players.get(userId);
    if (!player) return;
    if (player.rematchRequested) return;
    player.rematchRequested = true;
    this.broadcast("rematch_update", {
      byUserId: userId,
      allReady: [...this.state.players.values()].every((p) => p.rematchRequested),
    });
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------

  private computeWinnerSideByScore(): "a" | "b" | "draw" {
    if (this.state.scoreA > this.state.scoreB) return "a";
    if (this.state.scoreB > this.state.scoreA) return "b";
    return "draw";
  }

  private async endGame(reason: "target_score" | "rounds_done" | "forfeit", winnerSide: "a" | "b" | "draw") {
    if (this.finalized) return;
    this.finalized = true;
    this.clearPhaseTimer();
    this.clearTransitionTimer();
    this.state.phase = "ended";
    this.state.endReason = reason;
    this.state.winnerSide = winnerSide;

    const rankings = this.rankings(winnerSide);
    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings, winnerSide);
    } catch (e) {
      console.error(`[archery:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[archery:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      winnerSide,
      scoreA: this.state.scoreA,
      scoreB: this.state.scoreB,
      claims: this.claimHistory,
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 30_000);
  }

  private rankings(winnerSide: "a" | "b" | "draw"): Rankings {
    const list: Rankings = [];
    this.state.players.forEach((p) => {
      list.push({
        userId: p.userId,
        nickname: p.nickname,
        side: p.side as Team,
        teamIndex: p.teamIndex,
        rank: 0,
      });
    });
    // 승팀 members → 1위, 패팀 → 2위 (무승부면 양쪽 1위)
    for (const r of list) {
      if (winnerSide === "draw") r.rank = 1;
      else r.rank = r.side === winnerSide ? 1 : 2;
    }
    list.sort((a, b) => a.rank - b.rank || (a.side === "a" ? -1 : 1) || a.teamIndex - b.teamIndex);
    return list;
  }

  private async persistEnd(
    rankings: Rankings,
    winnerSide: "a" | "b" | "draw",
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();

    // 연습 세션(봇 포함) 여부 — 모든 포인트 0 + profiles 업데이트 skip.
    const isPractice = isPracticeSession(this.playerOrder);

    // 1:1 전용 게임. 승 +100, 패 -50, 무승부(공동 1위) 0.
    const resultRows = rankings.map((r) => {
      const player = this.state.players.get(r.userId);
      const forfeited = player?.forfeited === true;
      const points = isPractice
        ? 0
        : forfeited
          ? FORFEIT_PENALTY_POINTS
          : winnerSide === "draw"
            ? pointsForRank(1, 2, { tiedAtFirst: true })
            : pointsForRank(r.rank, 2);
      return {
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank: r.rank,
        points_awarded: points,
        final_score: r.side === "a" ? this.state.scoreA : this.state.scoreB,
        payload: {
          side: r.side,
          team_index: r.teamIndex,
          winner_side: winnerSide,
          forfeited,
        },
      };
    });

    {
      const winnerUserId = winnerSide === "draw"
        ? null
        : rankings.find((r) => r.rank === 1 && r.side === winnerSide)?.userId ?? null;
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: winnerUserId })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[archery:${this.roomId}] game_sessions update:`, error.message);
    }

    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error)
        console.error(`[archery:${this.roomId}] game_session_results insert:`, error.message);
    }

    {
      const claimsPayload = this.claimHistory;
      const { error } = await sb
        .from("archery_games")
        .update({
          final_score_a: this.state.scoreA,
          final_score_b: this.state.scoreB,
          final_claims: claimsPayload,
          ended_at: now,
        })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[archery:${this.roomId}] archery_games update:`, error.message);
    }

    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[archery:${this.roomId}] rooms update:`, error.message);
    }

    if (!isPractice) {
      for (const r of resultRows) {
        const isWinner = r.rank === 1 && winnerSide !== "draw";
        const isDraw = winnerSide === "draw";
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
            losses: prof.losses + (!isWinner && !isDraw ? 1 : 0),
            games_played: prof.games_played + 1,
          })
          .eq("id", r.user_id);
        if (error)
          console.error(`[archery:${this.roomId}] profiles(${r.user_id}) update:`, error.message);
      }
    }

    console.log(
      `[archery:${this.roomId}] persist complete winnerSide=${winnerSide} ${this.state.scoreA}:${this.state.scoreB}`,
    );
    return resultRows.map((r) => ({ userId: r.user_id, pointsAwarded: r.points_awarded }));
  }

  // ------------------------------------------------------------
  // 유틸
  // ------------------------------------------------------------

  private ownership(): Ownership {
    const total = RING_SIZES.reduce((s, n) => s + n, 0);
    const arr = new Array<Team | null>(total).fill(null);
    for (const c of this.state.cells) {
      if (c.owner === "a" || c.owner === "b") {
        arr[offsetOf(c.ring) + c.index] = c.owner;
      }
    }
    return arr;
  }

  private async logAction(
    userId: string | null,
    kind:
      | "round_started"
      | "cards_revealed"
      | "pick_cards"
      | "submit"
      | "round_ended",
    payload: Record<string, unknown>,
  ) {
    const sb = getServiceClient();
    const seq = this.actionSeq++;
    const { error } = await sb.from("archery_actions").insert({
      session_id: this.state.sessionId,
      round_index: this.state.currentRound,
      action_seq: seq,
      user_id: userId,
      action_kind: kind,
      payload,
    });
    if (error) console.error(`[archery:${this.roomId}] archery_actions insert:`, error.message);
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parsePickCards(payload: unknown): number[] | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const raw = p.cards;
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const n = Math.floor(v);
    if (n < 1 || n > 6) return null;
    out.push(n);
  }
  if (out.length === 0 || out.length > 2) return null;
  return out;
}

function parseSubmit(payload: unknown):
  | { ring: number; index: number; formula: string }
  | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.ring !== "number" || typeof p.index !== "number" || typeof p.formula !== "string") return null;
  const ring = Math.floor(p.ring);
  const index = Math.floor(p.index);
  if (ring < 0 || ring > 4 || index < 0 || index > 11) return null;
  const formula = p.formula.slice(0, 200);
  return { ring, index, formula };
}

