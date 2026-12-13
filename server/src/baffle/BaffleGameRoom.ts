import { Client, Delayed, Room } from "colyseus";
import { BaffleGameState, BafflePlayerState, SymbolState } from "./schema/BaffleGameState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { isBotUserId, loadBotProfiles } from "../lib/bot";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import { generateBalancedRuleSet } from "./rules/balance";
import {
  SYMBOLS,
  type Rule,
  type RuleSet,
  type SymbolId,
} from "./rules/types";
import type { RoundContext } from "./rules/context";
import { applyDeltas, evaluateNode, evaluateRound, type SymbolResolution } from "./rules/evaluator";
import { buildTemplateSet, type RuleTemplate } from "./rules/hints";

type CreateOptions = {
  gameId: string;      // = game_sessions.id
};

type JoinOptions = {
  token: string;
};

const INITIAL_PRICE = 100;
const STARTING_CASH = 100_000;
const MAX_ROUND = 20;
const ROUND_SECONDS = 120;
const HINTS_PER_ROUND = 3;

type TradeRecord = {
  userId: string;
  symbol: SymbolId;
  side: "buy" | "sell";
  qty: number;
  price: number;
};

type RoundStats = {
  volume: Record<SymbolId, { buy: number; sell: number; total: number }>;
  totalHeld: Record<SymbolId, number>;
  playerHoldings: Array<Record<SymbolId, number>>;
};

/**
 * Phase 4-E: 규칙 엔진 통합.
 *   - onCreate에서 밸런스 규칙 생성 + DB(stock_game_rules) 저장
 *   - 라운드 종료 시 RoundContext 구성 + evaluateRound + applyDeltas
 *   - state.symbols 업데이트 + stock_game_rounds INSERT + broadcast
 *
 * 거래(trade) 메시지는 Phase 5에서 구현. 지금은 trades 배열이 항상 비어있고
 * 거래량·보유량 데이터가 전부 0이라 B/C/D 유형 조건은 발동 안 함.
 * A/E 유형(다른 종목·가격 변동)만 라운드 2+부터 작동.
 */
export class BaffleGameRoom extends Room<BaffleGameState> {
  state = new BaffleGameState();
  maxClients = 10;
  autoDispose = true;

  private playerOrder: string[] = [];
  private roundTimer?: Delayed;
  private started = false;

  /** 서버 전용: 비공개 규칙 세트. 게임 종료 시까지 state에 올리지 않음. */
  private ruleSet!: RuleSet;

  /** 규칙의 자연어 템플릿(hint 포함). onJoin에서 각 client에 1회 전송. */
  private ruleTemplates: RuleTemplate[] = [];

  /** 남은 힌트 ID 큐 (셔플됨). endRound마다 HINTS_PER_ROUND개씩 pop. */
  private hintQueue: string[] = [];

  /** 라운드별 누적 거래. endRound에서 집계하고 초기화. */
  private trades: TradeRecord[] = [];

  /** 이전 라운드 데이터 (라운드 N 평가 시 사용). */
  private prevStartingPrices: Record<SymbolId, number> = emptyPrices();
  private prevDeltas: Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }> =
    emptyDeltas();
  private prevVolume: Record<SymbolId, { buy: number; sell: number; total: number }> =
    emptyVolume();
  private prevTotalHeld: Record<SymbolId, number> = emptyHeld();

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
    if (session.game_type !== "baffle_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.round = 0;
    this.state.maxRound = MAX_ROUND;

    for (const sym of SYMBOLS) {
      const s = new SymbolState();
      s.symbol = sym;
      s.price = INITIAL_PRICE;
      s.prevPrice = INITIAL_PRICE;
      this.state.symbols.push(s);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    // 규칙 생성 + 템플릿 + DB 저장
    const report = generateBalancedRuleSet();
    this.ruleSet = report.ruleSet;
    const templateSet = buildTemplateSet(this.ruleSet);
    this.ruleTemplates = templateSet.templates;
    this.hintQueue = templateSet.hintQueue;
    console.log(
      `[baffle:${this.roomId}] rules generated passed=${report.verdict.passed} score=${report.verdict.score} conflict=${(report.stats.conflictRate * 100).toFixed(1)}% hints=${this.hintQueue.length}`,
    );

    const { error: rulesErr } = await sb.from("stock_game_rules").insert({
      session_id: session.id,
      rules: report.ruleSet as unknown as Record<string, unknown>,
      initial_price: INITIAL_PRICE,
    });
    if (rulesErr) {
      if (rulesErr.code === "23505") {
        // 다른 Room이 이미 같은 session_id로 생성됨 (matchMaker filterBy 레이스).
        // 이 Room을 폐기하면 Colyseus는 생성 요청을 실패 처리 → 클라이언트가 재시도하면 기존 Room에 join.
        console.warn(`[baffle:${this.roomId}] duplicate session_id=${session.id}, discarding this room`);
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[baffle:${this.roomId}] stock_game_rules insert failed:`, rulesErr.message);
    }

    // 초기 prev 상태
    for (const s of SYMBOLS) this.prevStartingPrices[s] = INITIAL_PRICE;

    this.onMessage("ping", (client) => {
      client.send("pong", { ts: Date.now() });
    });

    // 재접속 시 Colyseus 가 onJoin 을 재호출하지 않아 1회성 send 메시지(rule_templates) 를
    // 받지 못함 → 클라가 접속 직후 이 메시지를 보내면 다시 전송.
    this.onMessage("request_rule_templates", (client) => {
      client.send("rule_templates", this.ruleTemplates);
    });

    this.onMessage("trade", (client, payload) => {
      void this.handleTrade(client, payload);
    });

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(`[baffle:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    // 봇 자동 참가 (player_order 중 is_bot 유저)
    await this.autoJoinBots();

    console.log(
      `[baffle:${this.roomId}] created session=${session.id} players=${this.playerOrder.length}`,
    );
  }

  /**
   * player_order 에 있는 봇 user_id 들을 state.players 에 등록.
   * 봇은 Colyseus client 없이 서버 자체적으로 "접속 완료" 상태로 둠.
   * 사람 참가자가 WebSocket 접속하면 total=playerOrder.length 가 되어 게임 시작.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const p = new BafflePlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      p.cash = STARTING_CASH;
      p.totalAsset = STARTING_CASH;
      for (const sym of SYMBOLS) p.holdings.set(sym, 0);
      this.state.players.set(botId, p);
      console.log(
        `[baffle:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startRound(1);
    }
  }

  /**
   * 라운드 시작 시 각 봇에게 2-4회 랜덤 거래를 스케줄링.
   * 각 거래는 라운드 내 20-80s 구간의 랜덤 시점에 실행.
   */
  private scheduleBotTrades(roundIndex: number) {
    const bots: string[] = [];
    this.state.players.forEach((p) => {
      if (isBotUserId(p.userId) && !p.forfeited) bots.push(p.userId);
    });
    if (bots.length === 0) return;

    for (const botId of bots) {
      const tradeCount = 2 + Math.floor(Math.random() * 3); // 2~4
      for (let i = 0; i < tradeCount; i++) {
        const delayMs = 20_000 + Math.floor(Math.random() * 60_000); // 20~80s
        this.clock.setTimeout(() => {
          if (this.state.phase !== "trading") return;
          if (this.state.round !== roundIndex) return;
          this.performBotTrade(botId);
        }, delayMs);
      }
    }
  }

  /**
   * 봇 1회 거래 수행 — 고수 heuristic.
   * ruleSet.rules 를 "치트" 모드로 읽어서, 이번 라운드 각 종목의 상승/하락 기대치를 평가.
   *   - 다음 라운드에 상승 발동 가능성이 큰 종목 → 매수
   *   - 하락 가능성이 큰 보유 종목 → 매도
   *   - 라운드 내 round-trip(같은 종목 매수→매도) 금지
   *   - 현금 20% 버퍼 유지
   */
  private performBotTrade(userId: string) {
    const player = this.state.players.get(userId);
    if (!player || player.forfeited) return;
    if (this.state.phase !== "trading") return;

    // 이번 라운드 평가용 컨텍스트. 거래/보유는 "현재까지 누적"이므로 B/C/D 유형 평가도 가능.
    const ctx = this.buildBotEvalContext();
    const expectations = this.evaluateSymbolExpectations(ctx);

    // 이 라운드에 이 봇이 이미 거래한 종목 — round-trip 방지.
    const tradedBySideInRound = new Map<SymbolId, "buy" | "sell">();
    for (const t of this.trades) {
      if (t.userId !== userId) continue;
      tradedBySideInRound.set(t.symbol, t.side);
    }

    // 후보 선정: 기대치의 절대값이 큰 순.
    const sorted = [...SYMBOLS].sort(
      (a, b) => Math.abs(expectations[b]) - Math.abs(expectations[a]),
    );

    let symbol: SymbolId | null = null;
    let side: "buy" | "sell" | null = null;
    for (const s of sorted) {
      const score = expectations[s];
      const already = tradedBySideInRound.get(s);
      if (score > 2) {
        // 상승 기대 → 매수 (단, 같은 라운드에 매도했으면 skip)
        if (already === "sell") continue;
        symbol = s;
        side = "buy";
        break;
      }
      if (score < -2 && (player.holdings.get(s) ?? 0) > 0) {
        // 하락 기대 + 보유 → 매도
        if (already === "buy") continue;
        symbol = s;
        side = "sell";
        break;
      }
    }

    // 명확한 신호가 없으면 거래 생략 — 고수는 함부로 거래 안 함.
    if (symbol === null || side === null) return;

    const symState = this.state.symbols.find((ss) => ss.symbol === symbol);
    if (!symState) return;
    const price = symState.price;
    if (price <= 0) return;

    const holding = player.holdings.get(symbol) ?? 0;
    let qty = 0;
    if (side === "buy") {
      // 현금의 30~50%로 매수. 20% 현금 버퍼.
      const strength = Math.min(0.5, 0.3 + Math.abs(expectations[symbol]) / 100);
      const cashSpend = Math.floor(player.cash * strength);
      const maxCashUsable = Math.max(0, player.cash - Math.floor(player.cash * 0.2));
      const spend = Math.min(cashSpend, maxCashUsable);
      qty = Math.floor(spend / price);
      if (qty < 1) return;
    } else {
      // 매도: 보유의 50~100% (하락 기대 강할수록 많이)
      const sellFrac = Math.min(1, 0.5 + Math.abs(expectations[symbol]) / 100);
      qty = Math.max(1, Math.floor(holding * sellFrac));
      qty = Math.min(qty, holding);
      if (qty < 1) return;
    }

    const total = price * qty;
    if (side === "buy") {
      player.cash -= total;
      player.holdings.set(symbol, (player.holdings.get(symbol) ?? 0) + qty);
    } else {
      player.holdings.set(symbol, holding - qty);
      player.cash += total;
    }
    this.trades.push({ userId, symbol, side, qty, price });
    this.recalculateTotalAssets();

    // DB 기록 (fire-and-forget)
    const sb = getServiceClient();
    void sb
      .from("stock_game_transactions")
      .insert({
        session_id: this.state.sessionId,
        round_index: this.state.round,
        user_id: userId,
        symbol,
        side,
        qty,
        price,
      })
      .then(({ error }) => {
        if (error) {
          console.error(
            `[baffle:${this.roomId}] bot stock_game_transactions insert:`,
            error.message,
          );
        }
      });
  }

  /**
   * 봇 전용 평가 컨텍스트 — 현재 라운드가 "종료되었다고 가정"했을 때의 RoundContext.
   * 완벽히 재구성하기는 어렵지만 (라운드가 아직 끝나지 않아 volume·held 도 중간값),
   * 평가의 "경향성"을 포착하는 용도.
   */
  private buildBotEvalContext(): RoundContext {
    const startingPrices = {} as Record<SymbolId, number>;
    for (const s of this.state.symbols) startingPrices[s.symbol as SymbolId] = s.price;

    const volume = emptyVolume();
    for (const t of this.trades) {
      const v = volume[t.symbol];
      if (t.side === "buy") v.buy += t.qty;
      else v.sell += t.qty;
      v.total += t.qty;
    }

    const totalHeld = emptyHeld();
    const playerHoldings: Array<Record<SymbolId, number>> = [];
    this.state.players.forEach((p) => {
      const ph = {} as Record<SymbolId, number>;
      for (const s of SYMBOLS) {
        const q = p.holdings.get(s) ?? 0;
        ph[s] = q;
        totalHeld[s] += q;
      }
      playerHoldings.push(ph);
    });

    return {
      round: this.state.round,
      startingPrices,
      prevStartingPrices: this.prevStartingPrices,
      prevDeltas: this.prevDeltas,
      volume,
      prevVolume: this.prevVolume,
      totalHeld,
      prevTotalHeld: this.prevTotalHeld,
      playerHoldings,
    };
  }

  /**
   * 각 종목별 기대 변동률(%). ruleSet.rules 를 ctx 로 평가해 조건이 이미 참이면 그 deltaPct 를 합산.
   * 하락 규칙 deltaPct 는 음수로 저장되어 있어 자연스럽게 상쇄된다.
   */
  private evaluateSymbolExpectations(ctx: RoundContext): Record<SymbolId, number> {
    const expectations = {} as Record<SymbolId, number>;
    for (const s of SYMBOLS) expectations[s] = 0;
    for (const rule of this.ruleSet.rules) {
      if (!evaluateNode(rule.node, ctx)) continue;
      expectations[rule.target] += rule.deltaPct;
    }
    return expectations;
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
      console.log(`[baffle:${this.roomId}] reconnect ${auth.userId}`);
      return;
    }

    const sb = getServiceClient();
    const { data: profile } = await sb
      .from("profiles")
      .select("username, avatar_url")
      .eq("id", auth.userId)
      .maybeSingle();

    const p = new BafflePlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    p.cash = STARTING_CASH;
    p.totalAsset = STARTING_CASH;
    for (const sym of SYMBOLS) p.holdings.set(sym, 0);
    this.state.players.set(auth.userId, p);

    console.log(
      `[baffle:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    // 템플릿은 접속 시 1회 전송 (state에 넣기엔 크고 정적)
    client.send("rule_templates", this.ruleTemplates);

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
      `[baffle:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
      console.log(`[baffle:${this.roomId}] reconnected ${p.nickname}`);
    } catch {
      console.log(
        `[baffle:${this.roomId}] reconnection timeout ${p.nickname} — 끝까지 자리 유지, 거래 참여 X`,
      );
      // connected=false 유지. 라운드는 계속 진행되고 이 플레이어는 거래 못 함.
      // 20라운드 완주 시 persistEnd가 이 플레이어도 포함해 영속화함.
    }
  }

  onDispose() {
    this.clearRoundTimer();
    console.log(`[baffle:${this.roomId}] disposed session=${this.state.sessionId}`);

    // 정상 endGame으로 마감된 경우가 아니면 abandoned 처리.
    // dispose는 모든 클라이언트가 떠난 뒤 자동 호출되므로 await 불가 — fire-and-forget.
    if (this.state.phase !== "ended" && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[baffle:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[baffle:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 거래 (Phase 5)
  // ------------------------------------------------------------

  private async handleTrade(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;

    // 입력 검증
    const parsed = parseTradePayload(payload);
    if (!parsed) {
      client.send("trade_rejected", { reason: "잘못된 요청" });
      return;
    }
    const { symbol, side, qty } = parsed;

    if (this.state.phase !== "trading") {
      client.send("trade_rejected", { reason: "지금은 거래 가능 시간이 아닙니다." });
      return;
    }

    const player = this.state.players.get(userId);
    if (!player) {
      client.send("trade_rejected", { reason: "플레이어 상태 없음" });
      return;
    }
    if (player.forfeited) {
      client.send("trade_rejected", { reason: "이미 게임을 포기했습니다." });
      return;
    }
    const symState = this.state.symbols.find((s) => s.symbol === symbol);
    if (!symState) {
      client.send("trade_rejected", { reason: `종목 ${symbol} 없음` });
      return;
    }

    const price = symState.price;
    const total = price * qty;

    if (side === "buy") {
      if (player.cash < total) {
        client.send("trade_rejected", { reason: `현금 부족 (필요: ${total.toLocaleString()}원)` });
        return;
      }
      player.cash -= total;
      player.holdings.set(symbol, (player.holdings.get(symbol) ?? 0) + qty);
    } else {
      const holding = player.holdings.get(symbol) ?? 0;
      if (holding < qty) {
        client.send("trade_rejected", { reason: `보유량 부족 (현재 ${holding}주)` });
        return;
      }
      player.holdings.set(symbol, holding - qty);
      player.cash += total;
    }

    // 라운드 집계용 메모리 기록
    this.trades.push({ userId, symbol, side, qty, price });

    // 총자산·등수 재계산
    this.recalculateTotalAssets();

    // 응답
    client.send("trade_accepted", {
      symbol,
      side,
      qty,
      price,
      total,
      cashAfter: player.cash,
      holdingAfter: player.holdings.get(symbol) ?? 0,
    });

    // DB에 기록 (fire-and-forget; 실패해도 게임은 계속)
    const sb = getServiceClient();
    const { error } = await sb.from("stock_game_transactions").insert({
      session_id: this.state.sessionId,
      round_index: this.state.round,
      user_id: userId,
      symbol,
      side,
      qty,
      price,
    });
    if (error) {
      console.error(`[baffle:${this.roomId}] stock_game_transactions insert:`, error.message);
    }
  }

  // ------------------------------------------------------------
  // 라운드
  // ------------------------------------------------------------

  private startRound(index: number) {
    const now = Date.now();
    this.state.round = index;
    this.state.phase = "trading";
    this.state.roundStartedAt = now;
    this.state.roundDeadline = now + ROUND_SECONDS * 1000;
    this.trades = [];

    const startingPrices: Record<string, number> = {};
    for (const s of this.state.symbols) startingPrices[s.symbol] = s.price;

    this.broadcast("round_started", {
      round: index,
      maxRound: MAX_ROUND,
      startingPrices,
      deadline: this.state.roundDeadline,
    });
    console.log(`[baffle:${this.roomId}] round ${index} started`);

    this.roundTimer = this.clock.setTimeout(() => {
      void this.endRound(index);
    }, ROUND_SECONDS * 1000);

    // 봇 거래 스케줄 (라운드별)
    this.scheduleBotTrades(index);
  }

  private async endRound(index: number) {
    this.clearRoundTimer();
    this.state.phase = "resolving";

    // 1) 현재 라운드 집계
    const startingPrices = this.snapshotPrices();
    const stats = this.aggregateRound();

    // 2) RoundContext 구성 + 평가
    const ctx: RoundContext = {
      round: index,
      startingPrices,
      prevStartingPrices: this.prevStartingPrices,
      prevDeltas: this.prevDeltas,
      volume: stats.volume,
      prevVolume: this.prevVolume,
      totalHeld: stats.totalHeld,
      prevTotalHeld: this.prevTotalHeld,
      playerHoldings: stats.playerHoldings,
    };
    const resolutions = evaluateRound(this.ruleSet, ctx);
    const endingPrices = applyDeltas(startingPrices, resolutions);

    // 3) state.symbols 업데이트 + 플레이어 총자산 재계산
    for (const s of this.state.symbols) {
      const r = resolutions[s.symbol as SymbolId];
      s.prevPrice = s.price;
      s.price = endingPrices[s.symbol as SymbolId];
      s.rose = r.rose;
      s.fell = r.fell;
      s.lastDeltaPct = r.deltaPct;
    }
    this.recalculateTotalAssets();

    // 4) DB 저장 (서비스 롤)
    const sb = getServiceClient();
    const { error: roundErr } = await sb.from("stock_game_rounds").insert({
      session_id: this.state.sessionId,
      round_index: index,
      started_at: new Date(this.state.roundStartedAt).toISOString(),
      ended_at: new Date().toISOString(),
      starting_prices: startingPrices,
      ending_prices: endingPrices,
      deltas: serializeResolutions(resolutions),
      volume: stats.volume,
      holdings_snapshot: {
        totalHeld: stats.totalHeld,
      },
    });
    if (roundErr) {
      console.error(`[baffle:${this.roomId}] stock_game_rounds insert failed:`, roundErr.message);
    }

    // 5) 힌트 공개
    const newHints = this.hintQueue.splice(0, HINTS_PER_ROUND);
    for (const h of newHints) this.state.revealedHintIds.push(h);

    // 6) broadcast
    this.broadcast("round_ended", {
      round: index,
      startingPrices,
      endingPrices,
      deltas: serializeResolutions(resolutions),
      volume: stats.volume,
      totalHeld: stats.totalHeld,
      rankings: this.rankings(),
      newHints,
    });

    // 7) 다음 라운드용 prev 업데이트
    this.prevStartingPrices = startingPrices;
    this.prevDeltas = toPrevDeltas(resolutions);
    this.prevVolume = stats.volume;
    this.prevTotalHeld = stats.totalHeld;

    // 8) 다음 라운드 or 종료
    if (index >= this.state.maxRound) {
      await this.endGame();
      return;
    }
    this.clock.setTimeout(() => this.startRound(index + 1), 1500);
  }

  private async endGame() {
    this.state.phase = "ended";
    console.log(`[baffle:${this.roomId}] game ended`);

    // 남은 힌트 전부 공개
    for (const h of this.hintQueue) this.state.revealedHintIds.push(h);
    this.hintQueue = [];

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd();
    } catch (e) {
      console.error(`[baffle:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[baffle:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      rankings: this.rankings(),
      rules: null,
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  /**
   * 게임 종료 시 영속화:
   *   - 공동 등수 재산정 + 포인트 계산
   *   - game_sessions.ended_at + winner_id
   *   - game_session_results bulk insert
   *   - stock_game_rules.revealed_at (규칙 공개 활성화)
   *   - rooms.status='finished', finished_at
   *   - profiles.total_points/wins/losses/games_played 업데이트
   */
  private async persistEnd(): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const players = Array.from(this.state.players.values());
    const playerCount = players.length;
    const isPractice = isPracticeSession(this.playerOrder);

    // 공동 등수 산정 (총자산 내림차순, 동점은 같은 rank, 다음 rank 건너뜀)
    const sorted = [...players].sort((a, b) => b.totalAsset - a.totalAsset);
    let currentRank = 0;
    let prevAsset = Number.POSITIVE_INFINITY;
    const results = sorted.map((p, i) => {
      if (p.totalAsset < prevAsset) {
        currentRank = i + 1;
        prevAsset = p.totalAsset;
      }
      const points = isPractice
        ? 0
        : p.forfeited
          ? FORFEIT_PENALTY_POINTS
          : pointsForRank(currentRank, playerCount);
      return {
        userId: p.userId,
        nickname: p.nickname,
        rank: currentRank,
        finalScore: p.totalAsset,
        pointsAwarded: points,
      };
    });

    const winner = results.find((r) => r.rank === 1);
    const sessionId = this.state.sessionId;

    // 1) game_sessions 마감
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: winner?.userId ?? null })
        .eq("id", sessionId);
      if (error) console.error(`[baffle:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results bulk insert
    {
      const rows = results.map((r) => ({
        session_id: sessionId,
        user_id: r.userId,
        rank: r.rank,
        points_awarded: r.pointsAwarded,
        final_score: r.finalScore,
        payload: null,
      }));
      const { error } = await sb.from("game_session_results").insert(rows);
      if (error) console.error(`[baffle:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) stock_game_rules.revealed_at
    {
      const { error } = await sb
        .from("stock_game_rules")
        .update({ revealed_at: now })
        .eq("session_id", sessionId);
      if (error) console.error(`[baffle:${this.roomId}] stock_game_rules reveal:`, error.message);
    }

    // 4) rooms 마감
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[baffle:${this.roomId}] rooms update:`, error.message);
    }

    // 5) profiles 업데이트 (플레이어별 read-modify-write)
    if (!isPractice) {
      for (const r of results) {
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
            total_points: prof.total_points + r.pointsAwarded,
            wins: prof.wins + (isWinner ? 1 : 0),
            losses: prof.losses + (isWinner ? 0 : 1),
            games_played: prof.games_played + 1,
          })
          .eq("id", r.userId);
        if (error) console.error(`[baffle:${this.roomId}] profiles(${r.userId}) update:`, error.message);
      }
    }

    console.log(
      `[baffle:${this.roomId}] persist complete winner=${winner?.nickname ?? "none"} players=${playerCount}`,
    );

    return results.map((r) => ({ userId: r.userId, pointsAwarded: r.pointsAwarded }));
  }

  // ------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------

  private snapshotPrices(): Record<SymbolId, number> {
    const p = {} as Record<SymbolId, number>;
    for (const s of this.state.symbols) p[s.symbol as SymbolId] = s.price;
    return p;
  }

  private aggregateRound(): RoundStats {
    const volume = emptyVolume();
    for (const t of this.trades) {
      const v = volume[t.symbol];
      if (t.side === "buy") v.buy += t.qty;
      else v.sell += t.qty;
      v.total += t.qty;
    }

    const totalHeld = emptyHeld();
    const playerHoldings: Array<Record<SymbolId, number>> = [];
    this.state.players.forEach((p) => {
      const ph = {} as Record<SymbolId, number>;
      for (const s of SYMBOLS) {
        const q = p.holdings.get(s) ?? 0;
        ph[s] = q;
        totalHeld[s] += q;
      }
      playerHoldings.push(ph);
    });

    return { volume, totalHeld, playerHoldings };
  }

  private recalculateTotalAssets() {
    this.state.players.forEach((p) => {
      let asset = p.cash;
      for (const s of this.state.symbols) {
        const q = p.holdings.get(s.symbol) ?? 0;
        asset += q * s.price;
      }
      p.totalAsset = asset;
    });
    // 등수 매김
    const sorted = Array.from(this.state.players.values()).sort(
      (a, b) => b.totalAsset - a.totalAsset,
    );
    let rank = 0;
    let prev = Number.POSITIVE_INFINITY;
    sorted.forEach((p, i) => {
      if (p.totalAsset < prev) {
        rank = i + 1;
        prev = p.totalAsset;
      }
      p.rank = rank;
    });
  }

  private rankings(): Array<{ userId: string; nickname: string; totalAsset: number; rank: number }> {
    const list: Array<{ userId: string; nickname: string; totalAsset: number; rank: number }> = [];
    this.state.players.forEach((p) => {
      list.push({ userId: p.userId, nickname: p.nickname, totalAsset: p.totalAsset, rank: p.rank });
    });
    return list.sort((a, b) => a.rank - b.rank);
  }

  private clearRoundTimer() {
    this.roundTimer?.clear();
    this.roundTimer = undefined;
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// 보조 함수 (파일 상단 const / state 바깥)
// ----------------------------------------------------------------

function emptyPrices(): Record<SymbolId, number> {
  const r = {} as Record<SymbolId, number>;
  for (const s of SYMBOLS) r[s] = INITIAL_PRICE;
  return r;
}

function emptyVolume(): Record<SymbolId, { buy: number; sell: number; total: number }> {
  const r = {} as Record<SymbolId, { buy: number; sell: number; total: number }>;
  for (const s of SYMBOLS) r[s] = { buy: 0, sell: 0, total: 0 };
  return r;
}

function emptyHeld(): Record<SymbolId, number> {
  const r = {} as Record<SymbolId, number>;
  for (const s of SYMBOLS) r[s] = 0;
  return r;
}

function emptyDeltas(): Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }> {
  const r = {} as Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }>;
  for (const s of SYMBOLS) r[s] = { rose: false, fell: false, deltaPct: 0 };
  return r;
}

function serializeResolutions(res: Record<SymbolId, SymbolResolution>) {
  const r = {} as Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }>;
  for (const s of SYMBOLS) {
    r[s] = { rose: res[s].rose, fell: res[s].fell, deltaPct: res[s].deltaPct };
  }
  return r;
}

function toPrevDeltas(
  res: Record<SymbolId, SymbolResolution>,
): Record<SymbolId, { rose: boolean; fell: boolean; deltaPct: number }> {
  return serializeResolutions(res);
}

// Rule import는 generator 내부에서만 사용. 여기선 참조만 유지.
void (null as unknown as Rule);

// ----------------------------------------------------------------
// 거래 payload 검증
// ----------------------------------------------------------------

function isSymbolId(v: unknown): v is SymbolId {
  return typeof v === "string" && (SYMBOLS as readonly string[]).includes(v);
}

function parseTradePayload(
  payload: unknown,
): { symbol: SymbolId; side: "buy" | "sell"; qty: number } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (!isSymbolId(p.symbol)) return null;
  if (p.side !== "buy" && p.side !== "sell") return null;
  const qty = typeof p.qty === "number" ? Math.floor(p.qty) : NaN;
  if (!Number.isFinite(qty) || qty < 1 || qty > 10_000) return null;
  return { symbol: p.symbol as SymbolId, side: p.side, qty };
}
