import { Client, Delayed, Room } from "colyseus";
import {
  SniperPlayerState,
  SniperState,
} from "./schema/SniperState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import { deal } from "./rules/deck";
import {
  compareHands,
  evaluateHand,
  HAND_RANK_LABELS,
  type HandRank,
  type HandRankLabel,
} from "./rules/hand";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

const BET_SECONDS = 30;
const SNIPE_SECONDS = 30;
const BETWEEN_HANDS_MS = 3000;
const STARTING_CHIPS = 1000;
const MIN_RAISE = 50;
const TOTAL_HANDS_DEFAULT = 10;

type BetAction =
  | { kind: "check" | "call" | "fold" | "allin" }
  | { kind: "raise"; amount: number };

type SnipeSubmission =
  | { target: string; predicted: HandRankLabel }
  | "skip";

type HandSnipeResult = {
  sniperUserId: string;
  target: string | null;
  predicted: HandRankLabel | null;
  skipped: boolean;
  success: boolean;
};

type HandPublicRank = {
  userId: string;
  label: HandRankLabel;
  tiebreakers: number[];
  cards: number[];      // 개인 카드 2장(폴드/저격패배 시에도 결과 화면에선 공개)
};

type HandResultPayload = {
  handIndex: number;
  communityCards: number[];
  pot: number;
  ranks: HandPublicRank[];                          // 폴드하지 않은 플레이어
  foldedUserIds: string[];
  snipeResults: HandSnipeResult[];
  snipedUserIds: string[];                          // 저격당해 패배 처리된 플레이어
  winnerUserIds: string[];
  perPlayerDelta: Array<{ userId: string; delta: number; chipsAfter: number }>;
};

export class SniperHoldemRoom extends Room<SniperState> {
  state = new SniperState();
  maxClients = 6;
  autoDispose = true;

  private playerOrder: string[] = [];
  private betTimer?: Delayed;
  private snipeTimer?: Delayed;
  private betweenTimer?: Delayed;
  private started = false;
  private finalized = false;

  /** 현재 핸드의 개인 카드. 서버 전용, 각 플레이어에게 send로 전달. */
  private privateCards = new Map<string, number[]>();
  /** 현재 핸드의 공용 카드 전체(미공개 포함). 서버 전용. */
  private pendingCommunity: number[] = [];
  /** 현재 핸드의 저격 선언. endSniping 시 공개. */
  private snipeSubmissions = new Map<string, SnipeSubmission>();
  /** 현재 베팅 라운드에 이미 행동한 플레이어 집합. 레이즈 발생 시 reset. */
  private actionsThisRound = new Set<string>();
  /** DB 로그용 시퀀스. */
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
    if (session.game_type !== "sniper_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.totalHands = TOTAL_HANDS_DEFAULT;
    this.state.startingChips = STARTING_CHIPS;
    this.state.minRaise = MIN_RAISE;
    this.state.betSeconds = BET_SECONDS;
    this.state.snipeSeconds = SNIPE_SECONDS;

    this.playerOrder = (session.player_order ?? []) as string[];
    this.state.expectedPlayers = this.playerOrder.length;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    // sniper_games row insert (중복 룸 레이스 가드)
    const { error: sgErr } = await sb.from("sniper_games").insert({
      session_id: session.id,
      max_players: this.playerOrder.length,
      total_hands: TOTAL_HANDS_DEFAULT,
      starting_chips: STARTING_CHIPS,
      min_raise: MIN_RAISE,
      snipe_seconds: SNIPE_SECONDS,
      bet_seconds: BET_SECONDS,
    });
    if (sgErr) {
      if (sgErr.code === "23505") {
        console.warn(
          `[sniper:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[sniper:${this.roomId}] sniper_games insert failed:`, sgErr.message);
    }

    this.onMessage("ping", (client) => client.send("pong", { ts: Date.now() }));
    this.onMessage("bet", (client, payload) => this.handleBet(client, payload));
    this.onMessage("snipe", (client, payload) => this.handleSnipe(client, payload));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      // 현재 핸드 즉시 폴드 처리 — 이후 핸드들도 chips=0이 아니어도 skip되도록 연동.
      p.folded = true;
      console.log(`[sniper:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    // 봇 자동 참가 (player_order 중 is_bot 유저)
    await this.autoJoinBots();

    console.log(
      `[sniper:${this.roomId}] created session=${session.id} players=${this.playerOrder.length}`,
    );
  }

  /**
   * player_order 에 있는 봇 user_id 들을 state.players 에 등록.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const p = new SniperPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      p.chips = STARTING_CHIPS;
      this.state.players.set(botId, p);
      console.log(
        `[sniper:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startNextHand();
    }
  }

  /** 현재 베팅 턴 유저가 봇이면 액션 스케줄. */
  private scheduleBotIfTurn() {
    if (this.state.phase !== "bet1" && this.state.phase !== "bet2") return;
    const idx = this.state.currentPlayerIndex;
    if (idx < 0) return;
    const uid = this.playerOrder[idx];
    if (!uid || !isBotUserId(uid)) return;
    const snapshotPhase = this.state.phase;
    const snapshotHand = this.state.currentHand;
    const snapshotPlayer = idx;
    this.clock.setTimeout(() => {
      if (this.state.phase !== snapshotPhase) return;
      if (this.state.currentHand !== snapshotHand) return;
      if (this.state.currentPlayerIndex !== snapshotPlayer) return;
      this.performBotBet(uid);
    }, botThinkDelay());
  }

  /** 봇 1회 베팅 액션 — 고수 heuristic. */
  private performBotBet(userId: string) {
    const player = this.state.players.get(userId);
    if (!player) return;
    if (player.folded || player.allin) {
      this.advanceTurn();
      return;
    }
    const toCall = this.state.currentMaxBet - player.currentBet;

    // 손패 강도 평가 — 서버 전용 데이터로 "치트" 열람.
    const priv = this.privateCards.get(userId) ?? [];
    // bet1: 개인 2 + 공개 2 (4장). bet2: 개인 2 + 공개 4 (6장).
    const visibleCommunity = [...this.state.communityCards];
    const combined = [...priv, ...visibleCommunity];
    const hr = evaluateHand(combined);
    const strongRank = hr.rank; // 0=high_card .. 6=four_of_a_kind
    const hasPair = strongRank >= 1;
    const highPair = strongRank === 1 && (hr.tiebreakers[0] ?? 0) >= 7;
    const threePlus = strongRank >= 3;
    const monster = strongRank >= 5; // full_house or four

    let action: BetAction;
    if (this.state.currentMaxBet === 0) {
      // 아직 아무도 베팅 안 함
      if (monster) {
        action = { kind: "raise", amount: Math.max(this.state.minRaise, 100) };
      } else if (threePlus || highPair) {
        action = { kind: "raise", amount: this.state.minRaise };
      } else {
        action = { kind: "check" };
      }
    } else {
      // 누군가 베팅함
      const chipsRatio = player.chips > 0 ? toCall / player.chips : Infinity;
      if (monster) {
        action = { kind: "allin" };
      } else if (threePlus) {
        action = { kind: "raise", amount: this.state.minRaise };
      } else if (hasPair && chipsRatio < 0.3) {
        action = { kind: "call" };
      } else if (strongRank === 0 && toCall > 100) {
        action = { kind: "fold" };
      } else if (toCall === 0) {
        action = { kind: "check" };
      } else if (chipsRatio < 0.15) {
        // 매우 싼 콜은 bluff catch
        action = { kind: "call" };
      } else {
        action = { kind: "fold" };
      }
    }

    const result = this.applyBet(player, action);
    if (!result.ok) {
      // raise가 불가(상한/칩 부족)면 call/check 로 fallback
      const fb: BetAction = toCall === 0 ? { kind: "check" } : { kind: "call" };
      const fbResult = this.applyBet(player, fb);
      if (!fbResult.ok) {
        // 그래도 실패 — 폴드
        this.applyBet(player, { kind: "fold" });
        void this.logAction(userId, "fold", { auto: true, bot: true });
        this.broadcast("bet_action", {
          userId,
          kind: "fold",
          amount: 0,
          pot: this.state.pot,
          currentMaxBet: this.state.currentMaxBet,
        });
        this.advanceTurn();
        return;
      }
      void this.logAction(userId, fb.kind, { bot: true, ...fbResult.log });
      this.broadcast("bet_action", {
        userId,
        kind: fbResult.log.realKind ?? fb.kind,
        amount: fbResult.log.amount ?? 0,
        pot: this.state.pot,
        currentMaxBet: this.state.currentMaxBet,
      });
      this.advanceTurn();
      return;
    }

    const kindForLog = action.kind === "raise" ? "raise" : action.kind;
    void this.logAction(userId, kindForLog, { bot: true, ...result.log });
    this.broadcast("bet_action", {
      userId,
      kind: result.log.realKind ?? action.kind,
      amount: result.log.amount ?? 0,
      pot: this.state.pot,
      currentMaxBet: this.state.currentMaxBet,
    });
    this.advanceTurn();
  }

  /** 저격 페이즈 시작 시 각 봇에 자동 저격 스케줄. */
  private scheduleBotSnipes() {
    const bots: string[] = [];
    this.state.players.forEach((p) => {
      if (isBotUserId(p.userId)) bots.push(p.userId);
    });
    if (bots.length === 0) return;
    const snapshotHand = this.state.currentHand;
    for (const botId of bots) {
      this.clock.setTimeout(() => {
        if (this.state.phase !== "sniping") return;
        if (this.state.currentHand !== snapshotHand) return;
        this.performBotSnipe(botId);
      }, botThinkDelay(1200, 3000));
    }
  }

  /**
   * 봇 저격 선택 — 공용 카드 + 베팅 패턴 분석 기반.
   *   - 폴드했고 공용 카드가 pair / straight-draw 신호가 없으면 skip (낭비 금지).
   *   - 가장 공격적으로 베팅한 상대를 타겟으로 "최고 가능 족보" 예측.
   *   - 공용 카드 pair 가 있으면 two_pair / three_of_a_kind / full_house 쪽.
   */
  private performBotSnipe(userId: string) {
    const player = this.state.players.get(userId);
    if (!player || player.snipeSubmitted) return;
    if (this.state.phase !== "sniping") return;

    const active = this.activePlayers().filter((p) => p.userId !== userId);
    const community = [...this.pendingCommunity];
    const communitySignal = this.analyzeCommunitySignal(community);

    let submission: SnipeSubmission;
    if (active.length === 0) {
      submission = "skip";
    } else if (!communitySignal.hasSignal) {
      // 강한 손패 가능성이 낮으면 skip
      submission = "skip";
    } else {
      // 가장 raise 많이 한 상대 선택 (totalBetThisHand 최대)
      const sorted = [...active].sort(
        (a, b) => b.totalBetThisHand - a.totalBetThisHand,
      );
      const target = sorted[0];
      // 공용 카드 신호 + 타겟 베팅 공격성에 따라 예측 랭크 결정
      const aggressive = target.totalBetThisHand >= 150;
      let predicted: HandRankLabel;
      if (communitySignal.hasTriple) {
        predicted = aggressive ? "full_house" : "three_of_a_kind";
      } else if (communitySignal.hasPair) {
        predicted = aggressive ? "three_of_a_kind" : "two_pair";
      } else if (communitySignal.hasStraightDraw) {
        predicted = aggressive ? "straight" : "one_pair";
      } else {
        predicted = "one_pair";
      }
      submission = { target: target.userId, predicted };
    }
    this.snipeSubmissions.set(userId, submission);
    player.snipeSubmitted = true;
    void this.logAction(
      userId,
      submission === "skip" ? "snipe_skip" : "snipe_submit",
      { bot: true },
    );
    this.broadcast("snipe_progress", {
      submittedUserIds: Array.from(this.snipeSubmissions.keys()),
      total: this.state.players.size,
    });
    if (this.snipeSubmissions.size >= this.state.players.size) {
      this.endSniping();
    }
  }

  /**
   * 공용 카드의 "강한 손패 가능성" 신호.
   *   hasPair: 공용 2장 같은 숫자
   *   hasTriple: 공용 3장 같은 숫자 (풀하우스/포카드 임박)
   *   hasStraightDraw: 공용 숫자 유니크 4장 중 range 4 이내 연속성
   *   hasSignal: 위 중 하나라도 true
   */
  private analyzeCommunitySignal(community: number[]): {
    hasPair: boolean;
    hasTriple: boolean;
    hasStraightDraw: boolean;
    hasSignal: boolean;
  } {
    const counts = new Map<number, number>();
    for (const c of community) counts.set(c, (counts.get(c) ?? 0) + 1);
    let hasPair = false;
    let hasTriple = false;
    for (const n of counts.values()) {
      if (n >= 3) hasTriple = true;
      else if (n >= 2) hasPair = true;
    }
    const uniq = [...new Set(community)].sort((a, b) => a - b);
    let hasStraightDraw = false;
    if (uniq.length >= 3) {
      for (let i = 0; i + 2 < uniq.length; i++) {
        // 연속 3장이 거리 2 이내면 straight draw 가능
        if (uniq[i + 2] - uniq[i] <= 3) {
          hasStraightDraw = true;
          break;
        }
      }
    }
    return {
      hasPair,
      hasTriple,
      hasStraightDraw,
      hasSignal: hasPair || hasTriple || hasStraightDraw,
    };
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
      // 재접속 — 개인 카드가 있다면 다시 보냄
      const myCards = this.privateCards.get(auth.userId);
      if (myCards) client.send("private_cards", { handIndex: this.state.currentHand, cards: myCards });
      return;
    }

    const sb = getServiceClient();
    const { data: profile } = await sb
      .from("profiles")
      .select("username, avatar_url")
      .eq("id", auth.userId)
      .maybeSingle();

    const p = new SniperPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    p.chips = STARTING_CHIPS;
    this.state.players.set(auth.userId, p);

    console.log(
      `[sniper:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startNextHand();
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(
      `[sniper:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
      const myCards = this.privateCards.get(userId);
      if (myCards) client.send("private_cards", { handIndex: this.state.currentHand, cards: myCards });
    } catch {
      console.log(`[sniper:${this.roomId}] reconnection timeout ${p.nickname}`);
      // 자기 턴에 걸리면 타임아웃이 자동 폴드 처리. 저격 페이즈는 skip.
    }
  }

  onDispose() {
    this.clearAllTimers();
    console.log(`[sniper:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[sniper:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[sniper:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 핸드 흐름
  // ------------------------------------------------------------

  private startNextHand() {
    // 핸드 index 0부터 시작. 바로 전 핸드에서 betweenTimer가 이걸 호출함.
    const handIndex = this.state.currentHand;

    // 핸드 상태 초기화
    this.state.pot = 0;
    this.state.currentMaxBet = 0;
    this.state.communityCards.clear();
    this.privateCards.clear();
    this.snipeSubmissions.clear();
    this.actionsThisRound.clear();
    this.state.players.forEach((p) => {
      p.folded = false;
      p.allin = false;
      p.currentBet = 0;
      p.totalBetThisHand = 0;
      p.snipeSubmitted = false;
      if (p.chips <= 0) {
        // 칩이 0이면 자동 폴드 (이번 핸드 참여 불가)
        p.folded = true;
      }
      if (p.forfeited) {
        // 중도 포기자는 매 핸드 자동 폴드 유지.
        p.folded = true;
      }
    });

    // 세션 전체에서 모두 칩 0이거나 1명만 남으면 조기 종료
    const alive = Array.from(this.state.players.values()).filter((p) => p.chips > 0).length;
    if (alive < 2) {
      console.log(`[sniper:${this.roomId}] early session end — only ${alive} alive`);
      void this.endSession("single_alive");
      return;
    }

    // 카드 분배
    const playerCount = this.playerOrder.length;
    const dealt = deal(playerCount);
    this.pendingCommunity = dealt.communityCards;
    for (let i = 0; i < playerCount; i++) {
      const uid = this.playerOrder[i];
      this.privateCards.set(uid, dealt.privateCards[i]);
    }

    // DB에 개인 카드 저장 (RLS로 본인만 조회 가능, 서버가 service_role로 insert)
    void this.persistPrivateCards(handIndex);

    // 각 플레이어에게 자기 카드 송신
    this.clients.forEach((client) => {
      const uid = this.userIdOf(client);
      if (!uid) return;
      const cards = this.privateCards.get(uid);
      if (cards) client.send("private_cards", { handIndex, cards });
    });

    // sniper_hands row insert
    void this.persistHandStart(handIndex);

    // 공용 2장 공개 → bet1
    this.state.communityCards.push(this.pendingCommunity[0]);
    this.state.communityCards.push(this.pendingCommunity[1]);

    // dealerIndex 로테이션: 0번 핸드 = 0, 1번 핸드 = 1, ... 단 자리의 플레이어가 chips>0이어야.
    this.state.dealerIndex = this.pickDealerIndex(handIndex);

    this.broadcast("hand_started", {
      handIndex,
      communityRevealed: 2,
      communityCards: [this.pendingCommunity[0], this.pendingCommunity[1]],
      dealerIndex: this.state.dealerIndex,
    });

    this.startBettingRound("bet1");
  }

  private pickDealerIndex(handIndex: number): number {
    const n = this.playerOrder.length;
    for (let step = 0; step < n; step++) {
      const idx = (handIndex + step) % n;
      const uid = this.playerOrder[idx];
      const p = this.state.players.get(uid);
      if (p && p.chips > 0) return idx;
    }
    return 0;
  }

  private revealTurn() {
    // 공용 2장 추가 공개 (총 4장)
    this.state.communityCards.push(this.pendingCommunity[2]);
    this.state.communityCards.push(this.pendingCommunity[3]);
    this.broadcast("community_revealed", {
      communityRevealed: 4,
      communityCards: [...this.state.communityCards],
    });
  }

  private startBettingRound(phase: "bet1" | "bet2") {
    this.state.phase = phase;
    this.state.currentMaxBet = 0;
    this.actionsThisRound.clear();
    this.state.players.forEach((p) => {
      p.currentBet = 0;
    });

    // 선 플레이어 결정: dealerIndex부터, 단 폴드/올인/칩0은 skip
    const n = this.playerOrder.length;
    for (let step = 0; step < n; step++) {
      const idx = (this.state.dealerIndex + step) % n;
      const uid = this.playerOrder[idx];
      const p = this.state.players.get(uid);
      if (p && !p.folded && !p.allin) {
        this.state.currentPlayerIndex = idx;
        this.armBetTimer();
        this.broadcastTurn();
        this.scheduleBotIfTurn();
        return;
      }
    }
    // 아무도 베팅할 수 있는 사람이 없음 → 즉시 라운드 종료
    this.endBettingRound();
  }

  private endBettingRound() {
    this.clearBetTimer();

    // currentBet 합산해서 팟에 추가
    let added = 0;
    this.state.players.forEach((p) => {
      added += p.currentBet;
      p.currentBet = 0;
    });
    this.state.pot += added;
    this.state.currentMaxBet = 0;
    this.actionsThisRound.clear();
    this.state.currentPlayerIndex = -1;

    this.broadcast("bet_round_ended", { phase: this.state.phase, pot: this.state.pot });

    const active = this.activePlayers();
    if (active.length === 0) {
      // 안전장치: 전원 폴드(이론상 발생하지 않음) — 투자액 환불.
      this.doShowdown({ skipSnipe: true });
      return;
    }

    if (active.length === 1) {
      // 활성 1명이면 더 이상 베팅 라운드는 의미 없지만, 폴드한 플레이어들도
      // 저격 선언으로 그 1명의 족보를 무효화할 수 있다. 공용 카드를 모두 공개하고
      // 바로 저격 페이즈로 진행한다.
      if (this.state.communityCards.length < 4) this.revealTurn();
      this.startSniping();
      return;
    }

    if (this.state.phase === "bet1") {
      this.revealTurn();
      this.startBettingRound("bet2");
    } else {
      this.startSniping();
    }
  }

  private advanceTurn() {
    if (this.isRoundComplete()) {
      this.endBettingRound();
      return;
    }
    const n = this.playerOrder.length;
    for (let step = 0; step < n; step++) {
      const next = (this.state.currentPlayerIndex + 1 + step) % n;
      const uid = this.playerOrder[next];
      const p = this.state.players.get(uid);
      if (!p) continue;
      if (!p.folded && !p.allin) {
        this.state.currentPlayerIndex = next;
        this.armBetTimer();
        this.broadcastTurn();
        this.scheduleBotIfTurn();
        return;
      }
    }
    // 아무도 더 행동할 사람이 없음
    this.endBettingRound();
  }

  private isRoundComplete(): boolean {
    const active = this.activePlayers();
    if (active.length <= 1) return true;
    const acting = active.filter((p) => !p.allin);
    if (acting.length === 0) return true;
    for (const p of acting) {
      if (!this.actionsThisRound.has(p.userId)) return false;
      if (p.currentBet !== this.state.currentMaxBet) return false;
    }
    return true;
  }

  // ------------------------------------------------------------
  // 베팅
  // ------------------------------------------------------------

  private handleBet(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (!(this.state.phase === "bet1" || this.state.phase === "bet2")) {
      client.send("action_rejected", { reason: "지금은 베팅 단계가 아닙니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player) return;
    if (player.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return;
    }
    if (player.folded || player.allin) {
      client.send("action_rejected", { reason: "이번 핸드는 더 행동할 수 없습니다." });
      return;
    }

    const parsed = parseBetPayload(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 베팅 요청" });
      return;
    }

    const result = this.applyBet(player, parsed);
    if (!result.ok) {
      client.send("action_rejected", { reason: result.reason });
      return;
    }

    void this.logAction(userId, parsed.kind === "raise" ? "raise" : parsed.kind, result.log);
    this.broadcast("bet_action", {
      userId,
      kind: result.log.realKind ?? parsed.kind,
      amount: result.log.amount ?? 0,
      pot: this.state.pot,
      currentMaxBet: this.state.currentMaxBet,
    });

    this.advanceTurn();
  }

  private applyBet(
    player: SniperPlayerState,
    action: BetAction,
  ): { ok: true; log: { amount?: number; realKind?: string } } | { ok: false; reason: string } {
    const maxBet = this.state.currentMaxBet;
    const toCall = maxBet - player.currentBet;

    switch (action.kind) {
      case "check": {
        if (toCall > 0) return { ok: false, reason: "콜할 금액이 있어 체크할 수 없습니다." };
        this.actionsThisRound.add(player.userId);
        return { ok: true, log: {} };
      }
      case "call": {
        if (toCall === 0) return { ok: false, reason: "콜할 금액이 없습니다. 체크를 사용하세요." };
        if (toCall >= player.chips) {
          // 콜할 칩이 부족 → 올인 처리
          const amt = player.chips;
          player.chips = 0;
          player.currentBet += amt;
          player.totalBetThisHand += amt;
          player.allin = true;
          this.actionsThisRound.add(player.userId);
          return { ok: true, log: { amount: amt, realKind: "allin" } };
        }
        player.chips -= toCall;
        player.currentBet += toCall;
        player.totalBetThisHand += toCall;
        this.actionsThisRound.add(player.userId);
        return { ok: true, log: { amount: toCall } };
      }
      case "raise": {
        const delta = action.amount;
        if (delta < this.state.minRaise) {
          return { ok: false, reason: `최소 레이즈는 ${this.state.minRaise}입니다.` };
        }
        const target = maxBet + delta;
        const eff = this.effectiveMaxBet();
        if (target > eff) {
          return { ok: false, reason: `레이즈 상한을 초과합니다(최대 ${eff}).` };
        }
        const diff = target - player.currentBet;
        if (diff > player.chips) {
          return { ok: false, reason: "칩이 부족합니다." };
        }
        player.chips -= diff;
        player.currentBet = target;
        player.totalBetThisHand += diff;
        this.state.currentMaxBet = target;
        this.actionsThisRound.clear();
        this.actionsThisRound.add(player.userId);
        return { ok: true, log: { amount: delta } };
      }
      case "fold": {
        player.folded = true;
        this.actionsThisRound.add(player.userId);
        return { ok: true, log: {} };
      }
      case "allin": {
        const amt = player.chips;
        if (amt <= 0) return { ok: false, reason: "올인할 칩이 없습니다." };
        const total = player.currentBet + amt;
        const eff = this.effectiveMaxBet();
        const capped = Math.min(total, eff);
        const used = capped - player.currentBet;
        if (used <= 0) {
          return { ok: false, reason: "올인 금액이 유효하지 않습니다." };
        }
        player.chips -= used;
        player.currentBet = capped;
        player.totalBetThisHand += used;
        if (player.chips === 0) player.allin = true;
        if (capped > this.state.currentMaxBet) {
          this.state.currentMaxBet = capped;
          this.actionsThisRound.clear();
        }
        this.actionsThisRound.add(player.userId);
        return { ok: true, log: { amount: used } };
      }
    }
  }

  private activePlayers(): SniperPlayerState[] {
    const out: SniperPlayerState[] = [];
    this.state.players.forEach((p) => {
      if (!p.folded) out.push(p);
    });
    return out;
  }

  private effectiveMaxBet(): number {
    const active = this.activePlayers();
    if (active.length === 0) return 0;
    let min = Number.POSITIVE_INFINITY;
    for (const p of active) {
      const avail = p.chips + p.currentBet;
      if (avail < min) min = avail;
    }
    return min === Number.POSITIVE_INFINITY ? 0 : min;
  }

  // ------------------------------------------------------------
  // 저격
  // ------------------------------------------------------------

  private startSniping() {
    this.state.phase = "sniping";
    this.state.currentPlayerIndex = -1;
    this.state.players.forEach((p) => {
      p.snipeSubmitted = false;
    });
    this.snipeSubmissions.clear();

    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + SNIPE_SECONDS * 1000;
    this.clearSnipeTimer();
    this.snipeTimer = this.clock.setTimeout(() => {
      this.endSniping();
    }, SNIPE_SECONDS * 1000);

    this.broadcast("sniping_started", {
      deadline: this.state.turnDeadline,
      snipeableTargets: this.activePlayers().map((p) => p.userId),
      ranks: HAND_RANK_LABELS,
    });

    this.scheduleBotSnipes();
  }

  private handleSnipe(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "sniping") {
      client.send("action_rejected", { reason: "지금은 저격 단계가 아닙니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player) return;
    if (player.snipeSubmitted) {
      client.send("action_rejected", { reason: "이미 저격 선언을 제출했습니다." });
      return;
    }

    const parsed = parseSnipePayload(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 저격 요청" });
      return;
    }

    if (parsed !== "skip") {
      if (parsed.target === userId) {
        client.send("action_rejected", { reason: "자기 자신은 저격할 수 없습니다." });
        return;
      }
      const target = this.state.players.get(parsed.target);
      if (!target) {
        client.send("action_rejected", { reason: "저격 대상을 찾을 수 없습니다." });
        return;
      }
      if (target.folded) {
        client.send("action_rejected", { reason: "폴드한 플레이어는 저격할 수 없습니다." });
        return;
      }
    }

    this.snipeSubmissions.set(userId, parsed);
    player.snipeSubmitted = true;
    void this.logAction(userId, parsed === "skip" ? "snipe_skip" : "snipe_submit", {});

    client.send("snipe_accepted", {});
    this.broadcast("snipe_progress", {
      submittedUserIds: Array.from(this.snipeSubmissions.keys()),
      total: this.state.players.size,
    });

    if (this.snipeSubmissions.size >= this.state.players.size) {
      this.endSniping();
    }
  }

  private endSniping() {
    if (this.state.phase !== "sniping") return;
    this.clearSnipeTimer();
    // 미제출자는 skip 처리
    this.state.players.forEach((p) => {
      if (!this.snipeSubmissions.has(p.userId)) {
        this.snipeSubmissions.set(p.userId, "skip");
        p.snipeSubmitted = true;
      }
    });
    this.doShowdown({ skipSnipe: false });
  }

  // ------------------------------------------------------------
  // 쇼다운
  // ------------------------------------------------------------

  private doShowdown(opts: { skipSnipe: boolean }) {
    this.state.phase = "showdown";

    const handIndex = this.state.currentHand;
    const active = this.activePlayers();
    const foldedUserIds: string[] = [];
    this.state.players.forEach((p) => {
      if (p.folded) foldedUserIds.push(p.userId);
    });

    // 각 활성 플레이어의 족보 계산
    const handRanks = new Map<string, HandRank>();
    const publicRanks: HandPublicRank[] = [];
    for (const p of active) {
      const priv = this.privateCards.get(p.userId) ?? [];
      const combined = [...priv, ...this.pendingCommunity];
      const hr = evaluateHand(combined);
      handRanks.set(p.userId, hr);
      publicRanks.push({
        userId: p.userId,
        label: hr.label,
        tiebreakers: hr.tiebreakers,
        cards: priv,
      });
    }

    // 저격 처리
    const snipeResults: HandSnipeResult[] = [];
    const snipedUserIds = new Set<string>();
    if (!opts.skipSnipe) {
      this.snipeSubmissions.forEach((sub, sniperUid) => {
        if (sub === "skip") {
          snipeResults.push({
            sniperUserId: sniperUid,
            target: null,
            predicted: null,
            skipped: true,
            success: false,
          });
          return;
        }
        const targetHr = handRanks.get(sub.target);
        // 저격 대상이 폴드했거나 족보가 없으면 저격 실패
        const success = !!targetHr && targetHr.label === sub.predicted;
        if (success) {
          snipedUserIds.add(sub.target);
          const sniper = this.state.players.get(sniperUid);
          if (sniper) sniper.snipeHits += 1;
        } else {
          const sniper = this.state.players.get(sniperUid);
          if (sniper) sniper.snipeMisses += 1;
        }
        snipeResults.push({
          sniperUserId: sniperUid,
          target: sub.target,
          predicted: sub.predicted,
          skipped: false,
          success,
        });
      });
    }

    // 승자 결정
    //   - 저격 안 당한 활성 플레이어 중 족보 최고
    //   - 동률 공동 승
    //   - 생존자 0명이면 투자액 환불
    const survivors = active.filter((p) => !snipedUserIds.has(p.userId));
    const winnerUserIds: string[] = [];
    const perPlayerDelta = new Map<string, number>();

    if (survivors.length === 0) {
      // 전원 저격당함 → 각자 투자액 환불
      this.state.players.forEach((p) => {
        if (p.totalBetThisHand > 0) {
          p.chips += p.totalBetThisHand;
          perPlayerDelta.set(p.userId, p.totalBetThisHand);
        }
      });
      this.state.pot = 0;
    } else {
      // 최고 족보
      survivors.sort((a, b) => compareHands(handRanks.get(b.userId)!, handRanks.get(a.userId)!));
      const topHr = handRanks.get(survivors[0].userId)!;
      for (const p of survivors) {
        const hr = handRanks.get(p.userId)!;
        if (compareHands(hr, topHr) === 0) winnerUserIds.push(p.userId);
        else break;
      }
      const share = Math.floor(this.state.pot / winnerUserIds.length);
      const remainder = this.state.pot - share * winnerUserIds.length;
      // 나머지는 dealerIndex에 가까운 첫 승자에게
      winnerUserIds.forEach((uid, i) => {
        const w = this.state.players.get(uid);
        if (!w) return;
        const gain = share + (i === 0 ? remainder : 0);
        w.chips += gain;
        w.handsWon += 1;
        perPlayerDelta.set(uid, (perPlayerDelta.get(uid) ?? 0) + gain);
      });
      this.state.pot = 0;
    }

    // 결과 broadcast
    //   delta = (받은 금액) - (이번 핸드 투자액). 음수면 손실, 양수면 이익.
    const payload: HandResultPayload = {
      handIndex,
      communityCards: [...this.pendingCommunity],
      pot: 0,
      ranks: publicRanks,
      foldedUserIds,
      snipeResults,
      snipedUserIds: Array.from(snipedUserIds),
      winnerUserIds,
      perPlayerDelta: Array.from(this.state.players.values()).map((p) => ({
        userId: p.userId,
        delta: (perPlayerDelta.get(p.userId) ?? 0) - p.totalBetThisHand,
        chipsAfter: p.chips,
      })),
    };

    this.state.lastShowdownJson = JSON.stringify(payload);
    void this.persistHandEnd(handIndex, payload);
    this.broadcast("showdown", payload);

    // 다음 핸드 또는 종료
    this.state.currentHand += 1;
    if (this.state.currentHand >= this.state.totalHands) {
      // 짧게 결과 보여주고 종료
      this.clearBetweenTimer();
      this.betweenTimer = this.clock.setTimeout(() => {
        void this.endSession("all_hands_done");
      }, BETWEEN_HANDS_MS);
      return;
    }
    this.state.phase = "between";
    this.clearBetweenTimer();
    this.betweenTimer = this.clock.setTimeout(() => {
      this.startNextHand();
    }, BETWEEN_HANDS_MS);
  }

  // ------------------------------------------------------------
  // 세션 종료
  // ------------------------------------------------------------

  private async endSession(reason: "all_hands_done" | "single_alive") {
    if (this.finalized) return;
    this.finalized = true;
    this.clearAllTimers();
    this.state.phase = "ended";

    const players = Array.from(this.state.players.values());
    const sorted = [...players].sort((a, b) => b.chips - a.chips);
    const n = this.playerOrder.length;
    const isPractice = isPracticeSession(this.playerOrder);

    let currentRank = 0;
    let prevChips = Number.POSITIVE_INFINITY;
    const rankings = sorted.map((p, i) => {
      if (p.chips < prevChips) {
        currentRank = i + 1;
        prevChips = p.chips;
      }
      const points = isPractice
        ? 0
        : p.forfeited
          ? FORFEIT_PENALTY_POINTS
          : pointsForRank(currentRank, n);
      return {
        userId: p.userId,
        nickname: p.nickname,
        sessionIndex: p.sessionIndex,
        chips: p.chips,
        snipeHits: p.snipeHits,
        snipeMisses: p.snipeMisses,
        handsWon: p.handsWon,
        rank: currentRank,
        points,
      };
    });

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings);
    } catch (e) {
      console.error(`[sniper:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[sniper:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      rankings,
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  // ------------------------------------------------------------
  // 영속화
  // ------------------------------------------------------------

  private async persistPrivateCards(handIndex: number) {
    const sb = getServiceClient();
    const rows: Array<{ session_id: string; hand_index: number; user_id: string; cards: number[] }> = [];
    this.privateCards.forEach((cards, uid) => {
      rows.push({
        session_id: this.state.sessionId,
        hand_index: handIndex,
        user_id: uid,
        cards,
      });
    });
    const { error } = await sb.from("sniper_private_cards").insert(rows);
    if (error) {
      console.error(`[sniper:${this.roomId}] sniper_private_cards insert:`, error.message);
    }
  }

  private async persistHandStart(handIndex: number) {
    const sb = getServiceClient();
    const { error } = await sb.from("sniper_hands").insert({
      session_id: this.state.sessionId,
      hand_index: handIndex,
      community_cards: this.pendingCommunity,
      pot: 0,
    });
    if (error) {
      console.error(`[sniper:${this.roomId}] sniper_hands insert:`, error.message);
    }
  }

  private async persistHandEnd(handIndex: number, payload: HandResultPayload) {
    const sb = getServiceClient();
    const { error } = await sb
      .from("sniper_hands")
      .update({
        community_cards: payload.communityCards,
        pot: 0,
        winner_user_ids: payload.winnerUserIds,
        snipe_submissions: payload.snipeResults,
        hand_ranks: payload.ranks,
        ended_at: new Date().toISOString(),
      })
      .eq("session_id", this.state.sessionId)
      .eq("hand_index", handIndex);
    if (error) {
      console.error(`[sniper:${this.roomId}] sniper_hands update:`, error.message);
    }
  }

  private async logAction(
    userId: string,
    kind:
      | "check"
      | "call"
      | "raise"
      | "fold"
      | "allin"
      | "snipe_submit"
      | "snipe_skip"
      | "reveal",
    payload: Record<string, unknown>,
  ) {
    const sb = getServiceClient();
    const seq = this.actionSeq++;
    const { error } = await sb.from("sniper_hand_actions").insert({
      session_id: this.state.sessionId,
      hand_index: this.state.currentHand,
      action_seq: seq,
      user_id: userId,
      phase: this.state.phase,
      action_kind: kind,
      payload,
    });
    if (error) {
      console.error(`[sniper:${this.roomId}] sniper_hand_actions insert:`, error.message);
    }
  }

  private async persistEnd(
    rankings: Array<{
      userId: string;
      nickname: string;
      sessionIndex: number;
      chips: number;
      snipeHits: number;
      snipeMisses: number;
      handsWon: number;
      rank: number;
      points: number;
    }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const winner = rankings.find((r) => r.rank === 1);
    const isPractice = isPracticeSession(this.playerOrder);

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: winner?.userId ?? null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[sniper:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const rows = rankings.map((r) => ({
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank: r.rank,
        points_awarded: r.points,
        final_score: r.chips,
        payload: {
          snipe_hits: r.snipeHits,
          snipe_misses: r.snipeMisses,
          hands_won: r.handsWon,
          session_index: r.sessionIndex,
        },
      }));
      const { error } = await sb.from("game_session_results").insert(rows);
      if (error) console.error(`[sniper:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) sniper_games final_*
    {
      const final_chips: Record<string, { chips: number; snipe_hits: number; snipe_misses: number; hands_won: number }> = {};
      for (const r of rankings) {
        final_chips[r.userId] = {
          chips: r.chips,
          snipe_hits: r.snipeHits,
          snipe_misses: r.snipeMisses,
          hands_won: r.handsWon,
        };
      }
      const { error } = await sb
        .from("sniper_games")
        .update({ final_chips, final_rankings: rankings })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[sniper:${this.roomId}] sniper_games update:`, error.message);
    }

    // 4) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[sniper:${this.roomId}] rooms update:`, error.message);
    }

    // 5) profiles
    if (!isPractice) {
      for (const r of rankings) {
        const isWinner = r.rank === 1;
        const { data: prof } = await sb
          .from("profiles")
          .select("total_points, wins, losses, games_played")
          .eq("id", r.userId)
          .maybeSingle();
        if (!prof) continue;
        const { error } = await sb
          .from("profiles")
          .update({
            total_points: prof.total_points + r.points,
            wins: prof.wins + (isWinner ? 1 : 0),
            losses: prof.losses + (isWinner ? 0 : 1),
            games_played: prof.games_played + 1,
          })
          .eq("id", r.userId);
        if (error) console.error(`[sniper:${this.roomId}] profiles(${r.userId}) update:`, error.message);
      }
    }

    return rankings.map((r) => ({ userId: r.userId, pointsAwarded: r.points }));
  }

  // ------------------------------------------------------------
  // 타이머 / broadcast
  // ------------------------------------------------------------

  private armBetTimer() {
    this.clearBetTimer();
    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + BET_SECONDS * 1000;
    this.betTimer = this.clock.setTimeout(() => this.handleBetTimeout(), BET_SECONDS * 1000);
  }

  private handleBetTimeout() {
    if (!(this.state.phase === "bet1" || this.state.phase === "bet2")) return;
    const idx = this.state.currentPlayerIndex;
    if (idx < 0) return;
    const uid = this.playerOrder[idx];
    const player = this.state.players.get(uid);
    if (!player || player.folded || player.allin) {
      this.advanceTurn();
      return;
    }
    // 자동 체크 가능하면 체크, 아니면 폴드
    const toCall = this.state.currentMaxBet - player.currentBet;
    if (toCall === 0) {
      this.actionsThisRound.add(uid);
      void this.logAction(uid, "check", { auto: true });
      this.broadcast("bet_action", {
        userId: uid,
        kind: "check",
        amount: 0,
        pot: this.state.pot,
        currentMaxBet: this.state.currentMaxBet,
      });
    } else {
      player.folded = true;
      this.actionsThisRound.add(uid);
      void this.logAction(uid, "fold", { auto: true });
      this.broadcast("bet_action", {
        userId: uid,
        kind: "fold",
        amount: 0,
        pot: this.state.pot,
        currentMaxBet: this.state.currentMaxBet,
      });
    }
    this.advanceTurn();
  }

  private clearBetTimer() {
    this.betTimer?.clear();
    this.betTimer = undefined;
  }

  private clearSnipeTimer() {
    this.snipeTimer?.clear();
    this.snipeTimer = undefined;
  }

  private clearBetweenTimer() {
    this.betweenTimer?.clear();
    this.betweenTimer = undefined;
  }

  private clearAllTimers() {
    this.clearBetTimer();
    this.clearSnipeTimer();
    this.clearBetweenTimer();
  }

  private broadcastTurn() {
    this.broadcast("turn", {
      phase: this.state.phase,
      currentPlayerIndex: this.state.currentPlayerIndex,
      currentUserId: this.playerOrder[this.state.currentPlayerIndex] ?? null,
      currentMaxBet: this.state.currentMaxBet,
      pot: this.state.pot,
      deadline: this.state.turnDeadline,
    });
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parseBetPayload(payload: unknown): BetAction | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.kind === "check" || p.kind === "call" || p.kind === "fold" || p.kind === "allin") {
    return { kind: p.kind };
  }
  if (p.kind === "raise") {
    const amount = typeof p.amount === "number" ? Math.floor(p.amount) : NaN;
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return { kind: "raise", amount };
  }
  return null;
}

function parseSnipePayload(payload: unknown): SnipeSubmission | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.skip === true) return "skip";
  if (typeof p.target !== "string" || p.target.length === 0) return null;
  if (typeof p.predicted !== "string") return null;
  if (!(HAND_RANK_LABELS as string[]).includes(p.predicted)) return null;
  return { target: p.target, predicted: p.predicted as HandRankLabel };
}
