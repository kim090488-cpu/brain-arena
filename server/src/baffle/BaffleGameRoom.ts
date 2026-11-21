import { Client, Delayed, Room } from "colyseus";
import { BaffleGameState, BafflePlayerState, SymbolState } from "./schema/BaffleGameState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";

type CreateOptions = {
  gameId: string;      // = game_sessions.id (/game/[gameId] 경로 파라미터 유지)
};

type JoinOptions = {
  token: string;
};

const SYMBOLS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const INITIAL_PRICE = 100;
const STARTING_CASH = 100_000;
const MAX_ROUND = 20;
const ROUND_SECONDS = 120;

/**
 * Phase 3-b 뼈대.
 *   - 접속 수신, 전원 입장 시 라운드 1 시작 메시지만 뿌림
 *   - 거래/규칙 평가/영속화는 Phase 4~5에서 구현
 */
export class BaffleGameRoom extends Room<BaffleGameState> {
  state = new BaffleGameState();
  maxClients = 10;
  autoDispose = true;

  /** game_sessions.player_order (uuid[]) */
  private playerOrder: string[] = [];

  private roundTimer?: Delayed;
  private started = false;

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

    // 종목 초기화 (전부 initial_price)
    for (const sym of SYMBOLS) {
      const s = new SymbolState();
      s.symbol = sym;
      s.price = INITIAL_PRICE;
      s.prevPrice = INITIAL_PRICE;
      this.state.symbols.push(s);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    this.onMessage("ping", (client) => {
      client.send("pong", { ts: Date.now() });
    });

    // Phase 5에서 처리할 자리 (지금은 수신 로그만)
    this.onMessage("trade", (client, payload) => {
      console.log(`[baffle:${this.roomId}] trade (not implemented yet):`, payload);
      client.send("trade_rejected", { reason: "거래 미구현 (Phase 5)" });
    });

    console.log(
      `[baffle:${this.roomId}] created session=${session.id} players=${this.playerOrder.length}`,
    );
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

    // 전원 입장 → 라운드 1 시작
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
    console.log(`[baffle:${this.roomId}] leave ${userId} consented=${consented}`);
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[baffle:${this.roomId}] reconnection timeout ${userId}`);
    }
  }

  onDispose() {
    this.clearRoundTimer();
    console.log(`[baffle:${this.roomId}] disposed session=${this.state.sessionId}`);
  }

  // ------------------------------------------------------------
  // 라운드 (Phase 3-b: 뼈대만. 실제 거래/평가는 Phase 5)
  // ------------------------------------------------------------

  private startRound(index: number) {
    const now = Date.now();
    this.state.round = index;
    this.state.phase = "trading";
    this.state.roundStartedAt = now;
    this.state.roundDeadline = now + ROUND_SECONDS * 1000;

    const startingPrices: Record<string, number> = {};
    for (const s of this.state.symbols) startingPrices[s.symbol] = s.price;

    this.broadcast("round_started", {
      round: index,
      maxRound: MAX_ROUND,
      startingPrices,
      deadline: this.state.roundDeadline,
    });
    console.log(`[baffle:${this.roomId}] round ${index} started`);

    // 임시: 라운드 끝나면 그냥 다음 라운드로 (실제 평가는 Phase 5)
    this.roundTimer = this.clock.setTimeout(() => {
      this.endRound(index);
    }, ROUND_SECONDS * 1000);
  }

  private endRound(index: number) {
    this.clearRoundTimer();
    this.state.phase = "resolving";

    // Phase 5: 여기서 규칙 평가 + 가격 업데이트
    this.broadcast("round_ended", {
      round: index,
      pricesAfter: Object.fromEntries(this.state.symbols.map((s) => [s.symbol, s.price])),
      deltas: {},
      volume: {},
      rankings: [],
    });

    if (index >= this.state.maxRound) {
      this.endGame();
      return;
    }
    this.clock.setTimeout(() => this.startRound(index + 1), 1500);
  }

  private endGame() {
    this.state.phase = "ended";
    console.log(`[baffle:${this.roomId}] game ended`);
    this.broadcast("game_ended", {
      rankings: [],
      rules: null,          // Phase 7에서 공개
      pointsAwarded: [],
    });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  // ------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------

  private clearRoundTimer() {
    this.roundTimer?.clear();
    this.roundTimer = undefined;
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}
