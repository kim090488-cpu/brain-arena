import { Client, Delayed, Room } from "colyseus";
import { RussianPlayerState, RussianState } from "./schema/RussianState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, pointsForRank, isPracticeSession } from "../lib/tournament/scoring";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import { createCylinder, shuffleCylinder, swapSlots } from "./rules/cylinder";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type RulesSnapshot = {
  player_count: number;
  cylinder_slots: number;
  bullet_count: number;
  starting_credits: number;
  elimination_target: number;
  investigation_cost: number;
  rotation_cost: number;
  bullet_exchange_cost: number;
  action_timeout: number;
  trigger_timeout: number;
};

const BETWEEN_TURNS_MS = 2000;

/**
 * 러시안 룰렛 룸.
 *   - 인원수별 규칙은 russian_rules 테이블에서 조회 → russian_games.rules_snapshot으로 복사.
 *   - 실린더 각 칸의 총알 여부는 서버 전용. 포인터는 공개.
 *   - 조사 결과는 그 플레이어에게만 send + DB(russian_private_info) 저장.
 *   - rotate는 전체 셔플(= 모든 플레이어의 조사 정보 무효화).
 *   - exchange는 두 slot swap(= 플레이어들은 어느 slot이 바뀌었는지 공개). 클라이언트가 자기 조사 기록을 swap 반영.
 */
export class RussianRoom extends Room<RussianState> {
  state = new RussianState();
  maxClients = 6;
  autoDispose = true;

  private playerOrder: string[] = [];
  private cylinder: boolean[] = [];
  private actionTimer?: Delayed;
  private triggerTimer?: Delayed;
  private betweenTimer?: Delayed;
  private started = false;
  private finalized = false;
  private actionSeq = 0;
  /**
   * 봇/플레이어가 자체 investigate 로 얻은 결과 캐시 (서버 전용).
   *   key: userId → Map<slot, hit>
   * rotate 발생 시 전체 비움. exchange 발생 시 a/b 가 서로 swap 되게 유지.
   */
  private privateInvestigations = new Map<string, Map<number, boolean>>();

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
    if (session.game_type !== "russian_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    const playerCount = this.playerOrder.length;

    // russian_rules에서 설정 로드
    const { data: rules, error: rulesErr } = await sb
      .from("russian_rules")
      .select("*")
      .eq("player_count", playerCount)
      .maybeSingle();
    if (rulesErr || !rules) {
      throw new Error(
        `russian_rules not configured for player_count=${playerCount}: ${rulesErr?.message ?? "not found"}`,
      );
    }
    const snapshot: RulesSnapshot = {
      player_count: playerCount,
      cylinder_slots: rules.cylinder_slots,
      bullet_count: rules.bullet_count,
      starting_credits: rules.starting_credits,
      elimination_target: rules.elimination_target,
      investigation_cost: rules.investigation_cost,
      rotation_cost: rules.rotation_cost,
      bullet_exchange_cost: rules.bullet_exchange_cost,
      action_timeout: rules.action_timeout,
      trigger_timeout: rules.trigger_timeout,
    };

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.playerCount = playerCount;
    this.state.cylinderSlots = snapshot.cylinder_slots;
    this.state.bulletCount = snapshot.bullet_count;
    this.state.startingCredits = snapshot.starting_credits;
    this.state.eliminationTarget = snapshot.elimination_target;
    this.state.investigationCost = snapshot.investigation_cost;
    this.state.rotationCost = snapshot.rotation_cost;
    this.state.bulletExchangeCost = snapshot.bullet_exchange_cost;
    this.state.actionTimeout = snapshot.action_timeout;
    this.state.triggerTimeout = snapshot.trigger_timeout;
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    // russian_games insert (중복 룸 레이스 가드)
    const { error: rgErr } = await sb.from("russian_games").insert({
      session_id: session.id,
      player_count: playerCount,
      rules_snapshot: snapshot,
    });
    if (rgErr) {
      if (rgErr.code === "23505") {
        console.warn(
          `[russian:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[russian:${this.roomId}] russian_games insert failed:`, rgErr.message);
    }

    // 실린더 초기화(서버 전용)
    this.cylinder = createCylinder(snapshot.cylinder_slots, snapshot.bullet_count);
    this.state.pointer = 0;

    this.onMessage("ping", (c) => c.send("pong", { ts: Date.now() }));
    this.onMessage("investigate", (c, p) => this.handleInvestigate(c, p));
    this.onMessage("rotate", (c, p) => this.handleRotate(c, p));
    this.onMessage("exchange", (c, p) => this.handleExchange(c, p));
    this.onMessage("end_action", (c, p) => this.handleEndAction(c, p));
    this.onMessage("trigger", (c, p) => this.handleTrigger(c, p));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      // 중도 포기자는 라운드/트리거 대상에서 제외되도록 alive=false 처리.
      if (p.alive) {
        p.alive = false;
        p.eliminatedRound = this.state.roundIndex;
        this.state.eliminatedCount += 1;
      }
      console.log(`[russian:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`);
      client.leave();
    });

    await this.autoJoinBots();

    console.log(
      `[russian:${this.roomId}] created session=${session.id} players=${playerCount} slots=${snapshot.cylinder_slots} bullets=${snapshot.bullet_count}`,
    );
  }

  /**
   * player_order 중 봇 user_id 를 state.players 에 등록.
   * 봇은 Colyseus client 없이 "접속됨"으로 둠. 사람 전원 접속 시 startRound 트리거.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const p = new RussianPlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.sessionIndex = idx;
      p.connected = true;
      p.credits = this.state.startingCredits;
      p.alive = true;
      this.state.players.set(botId, p);
      console.log(
        `[russian:${this.roomId}] bot joined ${p.nickname} seat=${idx}`,
      );
    }
    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startRound(0);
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

    const p = new RussianPlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.connected = true;
    p.credits = this.state.startingCredits;
    p.alive = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[russian:${this.roomId}] join ${p.nickname} seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );

    if (!this.started && this.state.players.size === this.playerOrder.length) {
      this.started = true;
      this.startRound(0);
    }
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    const p = this.state.players.get(userId);
    if (!p) return;
    p.connected = false;
    console.log(
      `[russian:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;
    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[russian:${this.roomId}] reconnection timeout ${p.nickname}`);
      // 턴 타이머가 자동 처리.
    }
  }

  onDispose() {
    this.clearAllTimers();
    console.log(`[russian:${this.roomId}] disposed session=${this.state.sessionId}`);
    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[russian:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[russian:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 라운드 흐름
  // ------------------------------------------------------------

  private startRound(index: number) {
    this.state.roundIndex = index;
    const currentIdx = this.pickNextAlive(this.state.currentPlayerIndex);
    if (currentIdx < 0) {
      void this.endSession("no_alive");
      return;
    }
    this.state.currentPlayerIndex = currentIdx;
    this.startActionPhase();
  }

  /** currentIdx 이후 가장 가까운 alive 플레이어 index. 자기 제외. -1이면 없음. */
  private pickNextAlive(currentIdx: number): number {
    const n = this.playerOrder.length;
    for (let step = 1; step <= n; step++) {
      const next = (currentIdx + step + n) % n;
      const uid = this.playerOrder[next];
      const p = this.state.players.get(uid);
      if (p && p.alive) return next;
    }
    return -1;
  }

  private startActionPhase() {
    this.state.phase = "action";
    this.armActionTimer();
    this.broadcastTurn();
    this.scheduleBotIfTurn();
  }

  private startTriggerPhase() {
    this.clearActionTimer();
    this.state.phase = "trigger";
    this.armTriggerTimer();
    this.broadcastTurn();
    this.scheduleBotIfTurn();
  }

  /**
   * 봇 heuristic (러시안) — 고수 수준:
   *   - action 단계: 조사 정보로 pointer 상태 확인.
   *       pointer known-danger → rotate (여유 있으면) 또는 exchange 로 safe-slot 과 교환.
   *       pointer known-safe   → 즉시 end_action.
   *       pointer unknown     → investigate (크레딧 여유 있을 때) 후 재귀 판단.
   *   - trigger 단계:
   *       pointer known-safe → 자기 자신에게 (안전 pass).
   *       아니면 다른 생존자 랜덤.
   */
  private scheduleBotIfTurn() {
    if (this.state.phase !== "action" && this.state.phase !== "trigger") return;
    const uid = this.playerOrder[this.state.currentPlayerIndex];
    if (!uid || !isBotUserId(uid)) return;
    const phaseSnapshot = this.state.phase;
    const roundSnapshot = this.state.roundIndex;
    const indexSnapshot = this.state.currentPlayerIndex;
    this.clock.setTimeout(() => {
      if (
        this.state.phase !== phaseSnapshot ||
        this.state.roundIndex !== roundSnapshot ||
        this.state.currentPlayerIndex !== indexSnapshot
      ) {
        return;
      }
      if (this.state.phase === "action") this.botAct(uid, 0);
      else if (this.state.phase === "trigger") this.botTrigger(uid);
    }, botThinkDelay(1200, 2500));
  }

  private botAct(uid: string, actionCount: number) {
    if (this.state.phase !== "action") return;
    const player = this.state.players.get(uid);
    if (!player || !player.alive) return;
    if (player.sessionIndex !== this.state.currentPlayerIndex) return;

    // 안전장치: 과잉 행동 방지
    if (actionCount >= 3) {
      this.startTriggerPhase();
      return;
    }

    const myKnown = this.privateInvestigations.get(uid) ?? new Map<number, boolean>();
    const pointer = this.state.pointer;
    const pointerKnown = myKnown.get(pointer); // true=danger, false=safe, undefined=unknown
    const canRotate = player.credits >= this.state.rotationCost;
    const canExchange = player.credits >= this.state.bulletExchangeCost;
    const canInvestigate = player.credits >= this.state.investigationCost;

    // 1) pointer 가 known-danger → 피한다
    if (pointerKnown === true) {
      // 선호: known-safe 슬롯과 exchange (비용 낮을 가능성)
      const safeSlots: number[] = [];
      for (const [s, hit] of myKnown.entries()) {
        if (!hit && s !== pointer) safeSlots.push(s);
      }
      if (canExchange && safeSlots.length > 0) {
        const other = safeSlots[Math.floor(Math.random() * safeSlots.length)];
        this.botDoExchange(player, pointer, other);
        this.clock.setTimeout(() => {
          if (this.state.phase !== "action") return;
          if (this.state.currentPlayerIndex !== player.sessionIndex) return;
          this.botAct(uid, actionCount + 1);
        }, botThinkDelay(900, 1600));
        return;
      }
      if (canRotate) {
        this.botDoRotate(player);
        this.clock.setTimeout(() => {
          if (this.state.phase !== "action") return;
          if (this.state.currentPlayerIndex !== player.sessionIndex) return;
          this.botAct(uid, actionCount + 1);
        }, botThinkDelay(900, 1600));
        return;
      }
      // 피할 수 없음 → 트리거 (다른 사람에게 쏘기)
      this.startTriggerPhase();
      return;
    }

    // 2) pointer 가 known-safe → 지체 없이 종료 (자기 자신 쏘면 안전)
    if (pointerKnown === false) {
      this.startTriggerPhase();
      return;
    }

    // 3) pointer unknown → investigate
    if (canInvestigate) {
      // 전략: pointer 슬롯을 우선 조사. 이미 조사했으면 다른 미조사 슬롯.
      let targetSlot = pointer;
      if (myKnown.has(targetSlot)) {
        const unknown: number[] = [];
        for (let i = 0; i < this.state.cylinderSlots; i++) {
          if (!myKnown.has(i)) unknown.push(i);
        }
        if (unknown.length === 0) {
          // 모든 슬롯 조사 완료 → 종료
          this.startTriggerPhase();
          return;
        }
        targetSlot = unknown[Math.floor(Math.random() * unknown.length)];
      }
      this.botDoInvestigate(player, targetSlot);
      this.clock.setTimeout(() => {
        if (this.state.phase !== "action") return;
        if (this.state.currentPlayerIndex !== player.sessionIndex) return;
        this.botAct(uid, actionCount + 1);
      }, botThinkDelay(900, 1600));
      return;
    }

    // 4) 아무것도 못 함 → 종료
    this.startTriggerPhase();
  }

  private botDoInvestigate(player: RussianPlayerState, slot: number) {
    player.credits -= this.state.investigationCost;
    player.investigationsMade += 1;
    const hit = this.cylinder[slot];
    this.recordInvestigation(player.userId, slot, hit);
    void this.logAction(player.userId, "investigate", {
      slot,
      cost: this.state.investigationCost,
      bot: true,
    });
    void this.persistPrivateInfo(player.userId, slot, hit);
    this.broadcast("action_result", {
      userId: player.userId,
      kind: "investigate",
      slot,
      creditsAfter: player.credits,
    });
  }

  private botDoRotate(player: RussianPlayerState) {
    player.credits -= this.state.rotationCost;
    this.cylinder = shuffleCylinder(this.cylinder);
    this.state.pointer = 0;
    this.privateInvestigations.clear();
    void this.logAction(player.userId, "rotate", {
      cost: this.state.rotationCost,
      bot: true,
    });
    this.broadcast("action_result", {
      userId: player.userId,
      kind: "rotate",
      creditsAfter: player.credits,
      pointer: this.state.pointer,
    });
    this.broadcast("cylinder_rotated", {});
  }

  private botDoExchange(player: RussianPlayerState, a: number, b: number) {
    player.credits -= this.state.bulletExchangeCost;
    this.cylinder = swapSlots(this.cylinder, a, b);
    for (const map of this.privateInvestigations.values()) {
      const aVal = map.get(a);
      const bVal = map.get(b);
      const aKnown = map.has(a);
      const bKnown = map.has(b);
      if (aKnown) map.delete(a);
      if (bKnown) map.delete(b);
      if (aKnown && aVal !== undefined) map.set(b, aVal);
      if (bKnown && bVal !== undefined) map.set(a, bVal);
    }
    void this.logAction(player.userId, "exchange", {
      a,
      b,
      cost: this.state.bulletExchangeCost,
      bot: true,
    });
    this.broadcast("action_result", {
      userId: player.userId,
      kind: "exchange",
      a,
      b,
      creditsAfter: player.credits,
    });
  }

  private botTrigger(uid: string) {
    if (this.state.phase !== "trigger") return;
    const shooter = this.state.players.get(uid);
    if (!shooter || !shooter.alive) return;
    if (shooter.sessionIndex !== this.state.currentPlayerIndex) return;

    const myKnown = this.privateInvestigations.get(uid) ?? new Map<number, boolean>();
    const pointer = this.state.pointer;
    const pointerKnown = myKnown.get(pointer);

    let target: RussianPlayerState | null = null;
    if (pointerKnown === false) {
      // 안전함을 알고 있음 → 자신에게 쏴서 안전 pass
      target = shooter;
    } else {
      // 알 수 없거나 위험 → 다른 생존자에게
      const others: RussianPlayerState[] = [];
      this.state.players.forEach((p) => {
        if (p.alive && p.userId !== uid) others.push(p);
      });
      if (others.length === 0) target = shooter;
      else target = others[Math.floor(Math.random() * others.length)];
    }

    this.applyTrigger(shooter, target, true);
  }

  /** 자/타 공용: 플레이어 investigate 결과 캐시. */
  private recordInvestigation(userId: string, slot: number, hit: boolean) {
    let m = this.privateInvestigations.get(userId);
    if (!m) {
      m = new Map<number, boolean>();
      this.privateInvestigations.set(userId, m);
    }
    m.set(slot, hit);
  }

  private finishTurn() {
    this.clearAllTimers();
    this.state.phase = "between";
    this.broadcast("turn_ended", {
      roundIndex: this.state.roundIndex,
      pointer: this.state.pointer,
    });
    this.betweenTimer = this.clock.setTimeout(() => {
      this.proceedAfterTurn();
    }, BETWEEN_TURNS_MS);
  }

  private proceedAfterTurn() {
    // 종료 조건 체크
    const aliveCount = this.aliveCount();
    if (
      this.state.eliminatedCount >= this.state.eliminationTarget ||
      aliveCount <= 1
    ) {
      void this.endSession("elimination_reached");
      return;
    }
    this.startRound(this.state.roundIndex + 1);
  }

  private aliveCount(): number {
    let n = 0;
    this.state.players.forEach((p) => {
      if (p.alive) n += 1;
    });
    return n;
  }

  // ------------------------------------------------------------
  // 액션 핸들러
  // ------------------------------------------------------------

  private requireActorAlive(client: Client): RussianPlayerState | null {
    const uid = this.userIdOf(client);
    if (!uid) return null;
    const p = this.state.players.get(uid);
    if (!p) return null;
    if (!p.alive) {
      client.send("action_rejected", { reason: "탈락한 플레이어는 행동할 수 없습니다." });
      return null;
    }
    if (p.sessionIndex !== this.state.currentPlayerIndex) {
      client.send("action_rejected", { reason: "당신의 차례가 아닙니다." });
      return null;
    }
    return p;
  }

  private handleInvestigate(client: Client, payload: unknown) {
    if (this.state.phase !== "action") {
      client.send("action_rejected", { reason: "지금은 액션 단계가 아닙니다." });
      return;
    }
    const player = this.requireActorAlive(client);
    if (!player) return;

    const slot = parseSlot(payload, this.state.cylinderSlots);
    if (slot === null) {
      client.send("action_rejected", { reason: "잘못된 칸 번호" });
      return;
    }
    if (player.credits < this.state.investigationCost) {
      client.send("action_rejected", { reason: "크레딧 부족" });
      return;
    }
    player.credits -= this.state.investigationCost;
    player.investigationsMade += 1;

    const hit = this.cylinder[slot];
    this.recordInvestigation(player.userId, slot, hit);
    void this.logAction(player.userId, "investigate", {
      slot,
      cost: this.state.investigationCost,
      // 조사 내용은 private_info로만 저장. action log의 payload엔 결과 저장 X.
    });
    void this.persistPrivateInfo(player.userId, slot, hit);

    client.send("investigation_result", { slot, hit });
    this.broadcast(
      "action_result",
      {
        userId: player.userId,
        kind: "investigate",
        slot,
        creditsAfter: player.credits,
      },
      { except: client },
    );
    client.send("action_result", {
      userId: player.userId,
      kind: "investigate",
      slot,
      creditsAfter: player.credits,
    });
  }

  private handleRotate(client: Client, _payload: unknown) {
    if (this.state.phase !== "action") {
      client.send("action_rejected", { reason: "지금은 액션 단계가 아닙니다." });
      return;
    }
    const player = this.requireActorAlive(client);
    if (!player) return;

    if (player.credits < this.state.rotationCost) {
      client.send("action_rejected", { reason: "크레딧 부족" });
      return;
    }
    player.credits -= this.state.rotationCost;
    this.cylinder = shuffleCylinder(this.cylinder);
    this.state.pointer = 0;
    this.privateInvestigations.clear(); // rotate 는 전체 셔플이라 조사 정보 무효화

    void this.logAction(player.userId, "rotate", {
      cost: this.state.rotationCost,
    });
    this.broadcast("action_result", {
      userId: player.userId,
      kind: "rotate",
      creditsAfter: player.credits,
      pointer: this.state.pointer,
    });
    this.broadcast("cylinder_rotated", {});
  }

  private handleExchange(client: Client, payload: unknown) {
    if (this.state.phase !== "action") {
      client.send("action_rejected", { reason: "지금은 액션 단계가 아닙니다." });
      return;
    }
    const player = this.requireActorAlive(client);
    if (!player) return;

    const parsed = parseExchangePayload(payload, this.state.cylinderSlots);
    if (!parsed) {
      client.send("action_rejected", { reason: "잘못된 교환 요청" });
      return;
    }
    if (parsed.a === parsed.b) {
      client.send("action_rejected", { reason: "같은 칸은 교환할 수 없습니다." });
      return;
    }
    if (player.credits < this.state.bulletExchangeCost) {
      client.send("action_rejected", { reason: "크레딧 부족" });
      return;
    }
    player.credits -= this.state.bulletExchangeCost;
    this.cylinder = swapSlots(this.cylinder, parsed.a, parsed.b);
    // 각 플레이어가 알고 있던 a/b 조사 결과를 서로 swap.
    for (const map of this.privateInvestigations.values()) {
      const aKnown = map.has(parsed.a);
      const bKnown = map.has(parsed.b);
      const aVal = map.get(parsed.a);
      const bVal = map.get(parsed.b);
      if (aKnown) map.delete(parsed.a);
      if (bKnown) map.delete(parsed.b);
      if (aKnown && aVal !== undefined) map.set(parsed.b, aVal);
      if (bKnown && bVal !== undefined) map.set(parsed.a, bVal);
    }

    void this.logAction(player.userId, "exchange", {
      a: parsed.a,
      b: parsed.b,
      cost: this.state.bulletExchangeCost,
    });
    this.broadcast("action_result", {
      userId: player.userId,
      kind: "exchange",
      a: parsed.a,
      b: parsed.b,
      creditsAfter: player.credits,
    });
  }

  private handleEndAction(client: Client, _payload: unknown) {
    if (this.state.phase !== "action") {
      client.send("action_rejected", { reason: "지금은 액션 단계가 아닙니다." });
      return;
    }
    const player = this.requireActorAlive(client);
    if (!player) return;
    void this.logAction(player.userId, "end_action", {});
    this.startTriggerPhase();
  }

  private handleTrigger(client: Client, payload: unknown) {
    if (this.state.phase !== "trigger") {
      client.send("action_rejected", { reason: "지금은 방아쇠 단계가 아닙니다." });
      return;
    }
    const shooter = this.requireActorAlive(client);
    if (!shooter) return;

    const parsed = parseTriggerPayload(payload);
    if (!parsed) {
      client.send("action_rejected", { reason: "타겟을 지정하세요." });
      return;
    }
    const target = this.state.players.get(parsed.target);
    if (!target) {
      client.send("action_rejected", { reason: "타겟을 찾을 수 없습니다." });
      return;
    }
    if (!target.alive) {
      client.send("action_rejected", { reason: "이미 탈락한 플레이어입니다." });
      return;
    }

    this.applyTrigger(shooter, target, false);
  }

  private applyTrigger(
    shooter: RussianPlayerState,
    target: RussianPlayerState,
    auto: boolean,
  ) {
    const slot = this.state.pointer;
    const hit = this.cylinder[slot];
    const pointerBefore = this.state.pointer;

    shooter.shotsAt += 1;
    if (hit) shooter.shotsHit += 1;

    if (hit) {
      target.alive = false;
      target.eliminatedRound = this.state.roundIndex;
      this.state.eliminatedCount += 1;
    }

    // 포인터 전진
    this.state.pointer = (this.state.pointer + 1) % this.state.cylinderSlots;

    // 모든 칸 다 돌면 자동 셔플
    if (this.state.pointer === 0) {
      this.cylinder = shuffleCylinder(this.cylinder);
      this.privateInvestigations.clear();
    }

    const resultPayload = {
      shooter: shooter.userId,
      target: target.userId,
      slot,
      hit,
      pointerBefore,
      pointerAfter: this.state.pointer,
      auto,
    };
    this.state.lastShotJson = JSON.stringify(resultPayload);
    void this.logAction(shooter.userId, auto ? "auto_trigger" : "trigger", resultPayload);
    void this.persistHand(this.state.roundIndex, shooter.userId, target.userId, slot, hit, pointerBefore);
    this.broadcast("shot_result", resultPayload);

    if (hit) {
      void this.logAction(target.userId, "eliminated", { round: this.state.roundIndex });
      this.broadcast("eliminated", {
        userId: target.userId,
        round: this.state.roundIndex,
      });
    }

    this.finishTurn();
  }

  // ------------------------------------------------------------
  // 타이머
  // ------------------------------------------------------------

  private armActionTimer() {
    this.clearActionTimer();
    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + this.state.actionTimeout * 1000;
    this.actionTimer = this.clock.setTimeout(() => {
      // 액션 단계 timeout → 바로 방아쇠 단계로
      if (this.state.phase === "action") {
        this.startTriggerPhase();
      }
    }, this.state.actionTimeout * 1000);
  }

  private armTriggerTimer() {
    this.clearTriggerTimer();
    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + this.state.triggerTimeout * 1000;
    this.triggerTimer = this.clock.setTimeout(() => {
      // 자동 타겟 = 자기 자신
      const uid = this.playerOrder[this.state.currentPlayerIndex];
      const p = this.state.players.get(uid);
      if (p && p.alive && this.state.phase === "trigger") {
        this.applyTrigger(p, p, true);
      }
    }, this.state.triggerTimeout * 1000);
  }

  private clearActionTimer() {
    this.actionTimer?.clear();
    this.actionTimer = undefined;
  }

  private clearTriggerTimer() {
    this.triggerTimer?.clear();
    this.triggerTimer = undefined;
  }

  private clearBetweenTimer() {
    this.betweenTimer?.clear();
    this.betweenTimer = undefined;
  }

  private clearAllTimers() {
    this.clearActionTimer();
    this.clearTriggerTimer();
    this.clearBetweenTimer();
  }

  private broadcastTurn() {
    this.broadcast("turn", {
      phase: this.state.phase,
      roundIndex: this.state.roundIndex,
      currentPlayerIndex: this.state.currentPlayerIndex,
      currentUserId: this.playerOrder[this.state.currentPlayerIndex] ?? null,
      pointer: this.state.pointer,
      deadline: this.state.turnDeadline,
    });
  }

  // ------------------------------------------------------------
  // 영속화
  // ------------------------------------------------------------

  private async logAction(
    userId: string,
    kind: string,
    payload: Record<string, unknown>,
  ) {
    const sb = getServiceClient();
    const seq = this.actionSeq++;
    const { error } = await sb.from("russian_actions").insert({
      session_id: this.state.sessionId,
      round_index: this.state.roundIndex,
      action_seq: seq,
      user_id: userId,
      action_kind: kind,
      payload,
    });
    if (error) {
      console.error(`[russian:${this.roomId}] russian_actions insert:`, error.message);
    }
  }

  private async persistPrivateInfo(userId: string, slot: number, hit: boolean) {
    const sb = getServiceClient();
    const { error } = await sb.from("russian_private_info").insert({
      session_id: this.state.sessionId,
      user_id: userId,
      round_index: this.state.roundIndex,
      slot,
      hit,
    });
    if (error) {
      console.error(`[russian:${this.roomId}] russian_private_info insert:`, error.message);
    }
  }

  private async persistHand(
    roundIndex: number,
    shooter: string,
    target: string,
    slot: number,
    hit: boolean,
    pointerBefore: number,
  ) {
    const sb = getServiceClient();
    const { error } = await sb.from("russian_hands").insert({
      session_id: this.state.sessionId,
      round_index: roundIndex,
      shooter_user_id: shooter,
      target_user_id: target,
      slot,
      hit,
      pointer_before: pointerBefore,
      pointer_after: this.state.pointer,
    });
    if (error) {
      console.error(`[russian:${this.roomId}] russian_hands insert:`, error.message);
    }
  }

  private async endSession(reason: string) {
    if (this.finalized) return;
    this.finalized = true;
    this.clearAllTimers();
    this.state.phase = "ended";

    const players = Array.from(this.state.players.values());
    // 순위: 생존자 먼저(credits 내림차순), 그 다음 탈락자(eliminatedRound 늦은 사람이 상위)
    const sorted = [...players].sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (a.alive) return b.credits - a.credits;
      return b.eliminatedRound - a.eliminatedRound;
    });
    const n = this.playerOrder.length;
    const isPractice = isPracticeSession(this.playerOrder);

    let currentRank = 0;
    let prevAlive = true;
    let prevCredits = Number.POSITIVE_INFINITY;
    let prevEliminated = Number.POSITIVE_INFINITY;
    const rankings = sorted.map((p, i) => {
      // 동점 판정
      if (p.alive !== prevAlive || (p.alive && p.credits < prevCredits) || (!p.alive && p.eliminatedRound < prevEliminated)) {
        currentRank = i + 1;
        prevAlive = p.alive;
        prevCredits = p.credits;
        prevEliminated = p.eliminatedRound;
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
        alive: p.alive,
        credits: p.credits,
        eliminatedRound: p.eliminatedRound,
        shotsAt: p.shotsAt,
        shotsHit: p.shotsHit,
        investigationsMade: p.investigationsMade,
        rank: currentRank,
        points,
      };
    });

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankings);
    } catch (e) {
      console.error(`[russian:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[russian:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", { reason, rankings, pointsAwarded });
    this.clock.setTimeout(() => this.disconnect(), 10_000);
  }

  private async persistEnd(
    rankings: Array<{
      userId: string;
      nickname: string;
      sessionIndex: number;
      alive: boolean;
      credits: number;
      eliminatedRound: number;
      shotsAt: number;
      shotsHit: number;
      investigationsMade: number;
      rank: number;
      points: number;
    }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const winner = rankings.find((r) => r.rank === 1);
    const isPractice = isPracticeSession(this.playerOrder);

    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: winner?.userId ?? null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[russian:${this.roomId}] game_sessions update:`, error.message);
    }

    {
      const rows = rankings.map((r) => ({
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank: r.rank,
        points_awarded: r.points,
        final_score: r.credits,
        payload: {
          alive: r.alive,
          eliminated_round: r.eliminatedRound,
          shots_at: r.shotsAt,
          shots_hit: r.shotsHit,
          investigations_made: r.investigationsMade,
          session_index: r.sessionIndex,
        },
      }));
      const { error } = await sb.from("game_session_results").insert(rows);
      if (error) console.error(`[russian:${this.roomId}] game_session_results insert:`, error.message);
    }

    {
      const { error } = await sb
        .from("russian_games")
        .update({ ended_at: now, final_rankings: rankings })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[russian:${this.roomId}] russian_games update:`, error.message);
    }

    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[russian:${this.roomId}] rooms update:`, error.message);
    }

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
        if (error) console.error(`[russian:${this.roomId}] profiles(${r.userId}) update:`, error.message);
      }
    }

    return rankings.map((r) => ({ userId: r.userId, pointsAwarded: r.points }));
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parseSlot(payload: unknown, slots: number): number | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const s = typeof p.slot === "number" ? Math.floor(p.slot) : NaN;
  if (!Number.isFinite(s) || s < 0 || s >= slots) return null;
  return s;
}

function parseExchangePayload(payload: unknown, slots: number): { a: number; b: number } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const a = typeof p.a === "number" ? Math.floor(p.a) : NaN;
  const b = typeof p.b === "number" ? Math.floor(p.b) : NaN;
  if (!Number.isFinite(a) || a < 0 || a >= slots) return null;
  if (!Number.isFinite(b) || b < 0 || b >= slots) return null;
  return { a, b };
}

function parseTriggerPayload(payload: unknown): { target: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.target !== "string" || p.target.length === 0) return null;
  return { target: p.target };
}
