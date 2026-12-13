import { Client, Delayed, Room } from "colyseus";
import {
  OmokCoord,
  OmokPlayerState,
  OmokReveal,
  OmokState,
  OmokStone,
} from "./schema/OmokState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, isPracticeSession, pointsForRank } from "../lib/tournament/scoring";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import {
  countFives,
  createEmptyBoard,
  validateContiguousTriple,
  type Coord,
  type MutableBoard,
} from "./rules/board";
import { resolvePosition, validateBid, type TieRule } from "./rules/bidding";
import { canBidThisRound, carryOver, pointsForRound } from "./rules/points";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type Mode = "1v1" | "multi";

type RulesSnapshot = {
  mode: Mode;
  board_size: number;
  base_points_per_round: number;
  carry_over_ratio_num: number;
  carry_over_ratio_den: number;
  positions_per_round: number;
  choose_seconds: number;
  bid_seconds: number;
  min_bid_per_position: number;
  exact_five: boolean;
  tie_rule: TieRule;
  max_rounds: number;
};

const COLOR_PALETTE = [
  "#111111", // 플레이어 1 — 검정
  "#f1f1f1", // 플레이어 2 — 흰색
  "#e23b3b", // 3 — 빨강
  "#2b7cf1", // 4 — 파랑
  "#f9d12b", // 5 — 노랑
  "#2dbf6b", // 6 — 초록
];

/**
 * 포인트 오목 룸(point_omok_v1).
 *   - Mode A (1:1 원작): maxPlayers=2. tieRule='not_chooser' 강제 (선택자가 아닌 쪽 우선).
 *   - Mode B (4~6인 개인전): maxPlayers=4~6. tieRule=관리자 설정(기본 'rotating').
 *   - 3인은 서버는 지원하되 기본 /rooms/new UI는 숨김(커스텀 대회 전용).
 *
 * 각 라운드:
 *   choosing (chooserUserId 가 N칸 선택, 90s)
 *   → bidding (전원 비공개 배팅, 90s)
 *   → reveal (각 위치 승자 공개, stones 추가, 5목 체크, 2.5s)
 *   → 다음 라운드 or 종료 (보드 꽉 참 / 최대 라운드 / 5목 승자 발생)
 */
export class PointOmokRoom extends Room<OmokState> {
  state = new OmokState();
  maxClients = 6;
  autoDispose = true;

  private started = false;
  private finalized = false;

  private rules!: RulesSnapshot;
  private playerOrderSeats: string[] = [];
  private board!: MutableBoard;

  /** 서버 메모리 전용: 각 유저의 현재 보유 포인트. */
  private pointsByUser = new Map<string, number>();
  /** 서버 메모리 전용: 각 라운드의 비공개 배팅. round -> userId -> amounts. */
  private pendingBids = new Map<string, number[]>();
  /** 라운드별 전체 기록 (세션 종료 후 DB insert). */
  private roundLog: Array<{
    round: number;
    chooserUserId: string;
    positions: Coord[];
    bids: Record<string, number[]>;
    stones: Array<{ r: number; c: number; userId: string }>;
    pointsBefore: Record<string, number>;
    pointsGranted: Record<string, number>;
    pointsSpent: Record<string, number>;
    pointsCarryover: Record<string, number>;
  }> = [];

  private phaseTimer?: Delayed;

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
    if (session.game_type !== "point_omok_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrderSeats = (session.player_order ?? []) as string[];
    const n = this.playerOrderSeats.length;
    if (n < 2 || n > 6) {
      throw new Error(`point_omok requires 2..6 players, got ${n}`);
    }
    this.maxClients = n;

    const mode: Mode = n === 2 ? "1v1" : "multi";

    // 규칙 로드
    const { data: ruleRow, error: ruleErr } = await sb
      .from("point_omok_rules")
      .select("*")
      .eq("mode", mode)
      .maybeSingle();
    if (ruleErr) throw new Error(`load rules failed: ${ruleErr.message}`);
    if (!ruleRow) throw new Error(`rules not found for mode=${mode}`);
    const effectiveTieRule: TieRule =
      mode === "1v1" ? "not_chooser" : ((ruleRow.tie_rule as TieRule) ?? "rotating");

    this.rules = {
      mode,
      board_size: ruleRow.board_size as number,
      base_points_per_round: ruleRow.base_points_per_round as number,
      carry_over_ratio_num: ruleRow.carry_over_ratio_num as number,
      carry_over_ratio_den: ruleRow.carry_over_ratio_den as number,
      positions_per_round: ruleRow.positions_per_round as number,
      choose_seconds: ruleRow.choose_seconds as number,
      bid_seconds: ruleRow.bid_seconds as number,
      min_bid_per_position: ruleRow.min_bid_per_position as number,
      exact_five: ruleRow.exact_five as boolean,
      tie_rule: effectiveTieRule,
      max_rounds: ruleRow.max_rounds as number,
    };

    // state 초기화
    this.state.sessionId = session.id;
    this.state.roomId = session.room_id as string;
    this.state.mode = mode;
    this.state.boardSize = this.rules.board_size;
    this.state.positionsPerRound = this.rules.positions_per_round;
    this.state.minBidPerPosition = this.rules.min_bid_per_position;
    this.state.basePointsPerRound = this.rules.base_points_per_round;
    this.state.maxRounds = this.rules.max_rounds;
    this.state.exactFive = this.rules.exact_five;
    this.state.tieRule = effectiveTieRule;
    this.state.chooseSeconds = this.rules.choose_seconds;
    this.state.bidSeconds = this.rules.bid_seconds;

    this.board = createEmptyBoard(this.rules.board_size);

    // 프로필 로드(nickname, avatar)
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

    // playerOrder + color 배정
    const colorByUser: Record<string, string> = {};
    for (let i = 0; i < this.playerOrderSeats.length; i++) {
      const uid = this.playerOrderSeats[i];
      const color = COLOR_PALETTE[i] ?? "#aaa";
      colorByUser[uid] = color;
      const ps = new OmokPlayerState();
      ps.userId = uid;
      ps.nickname = profileById.get(uid)?.nickname ?? "익명";
      ps.avatarUrl = profileById.get(uid)?.avatar ?? "";
      ps.color = color;
      ps.connected = false;
      this.state.players.set(uid, ps);
      this.state.playerOrder.push(uid);
      // 초기 포인트는 라운드 시작 시 지급. 서버 메모리는 0 으로 시작.
      this.pointsByUser.set(uid, 0);
    }

    // priorityOrder 는 플레이어 순서 그대로 (셔플은 아래에서 session 생성 시 랜덤 순서였다고 가정).
    // 데블스플랜 규칙: 게임 시작 시 우선순위 랜덤 → 여기선 playerOrderSeats 를 Fisher-Yates.
    const priority = [...this.playerOrderSeats];
    for (let i = priority.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [priority[i], priority[j]] = [priority[j], priority[i]];
    }
    for (const u of priority) this.state.priorityOrder.push(u);

    // point_omok_games row 생성 (스냅샷)
    await sb.from("point_omok_games").insert({
      session_id: session.id,
      mode,
      rules_snapshot: this.rules,
      color_by_user: colorByUser,
      priority_order: priority,
    });

    this.setupMessages();

    // 봇 자동 참가 (player_order 중 is_bot 유저)
    await this.autoJoinBots();
  }

  /**
   * player_order 에 있는 봇 user_id 들의 state.players.connected=true 로 전환.
   * 봇은 Colyseus client 없이 "접속 완료" 상태로 둠. 사람이 접속해 모두 차면 자동 시작.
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
        `[omok:${this.roomId}] bot joined ${p.nickname}(${botId.slice(0, 8)})`,
      );
    }
    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      this.startRound(1);
    }
  }

  async onAuth(_client: Client, options: JoinOptions): Promise<VerifiedUser> {
    return await verifySupabaseJwt(options?.token);
  }

  async onJoin(client: Client, _options: JoinOptions, auth: VerifiedUser) {
    const userId = auth.userId;
    client.userData = { userId };
    if (!this.playerOrderSeats.includes(userId)) {
      client.leave(1000, "not a participant");
      return;
    }
    const p = this.state.players.get(userId);
    if (p) p.connected = true;

    // 접속 시 개인 포인트 현재값 전송
    this.sendPrivateState(client, userId);

    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      this.startRound(1);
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
        this.sendPrivateState(client, userId);
      }
    } catch {
      // 60초 초과 → forfeit 처리: 해당 플레이어는 "탈락 상태"로 두고 나머지만으로 계속.
      // 2인(1v1) 이면 즉시 종료.
      if (this.state.mode === "1v1") {
        if (userId && !this.finalized) {
          void this.endGame("forfeit", this.otherUserId(userId));
        }
      }
    }
  }

  async onDispose() {
    this.clearPhaseTimer();
    console.log(`[omok:${this.roomId}] disposed session=${this.state.sessionId}`);
    if (!this.finalized && this.state.sessionId) {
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

  // ------------------------------------------------------------
  // 메시지 설정
  // ------------------------------------------------------------
  private setupMessages() {
    this.onMessage("choose", (client, raw: unknown) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      if (this.state.phase !== "choosing") return;
      if (this.state.chooserUserId !== userId) {
        client.send("error_choose", { reason: "not_your_turn" });
        return;
      }
      const positions = this.parsePositions(raw);
      if (!positions) {
        client.send("error_choose", { reason: "invalid_payload" });
        return;
      }
      const check = validateContiguousTriple(
        this.board,
        positions,
        this.rules.positions_per_round,
      );
      if (!check.ok) {
        client.send("error_choose", { reason: check.reason });
        return;
      }
      this.applyChosenPositions(positions);
    });

    this.onMessage("bid", (client, raw: unknown) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      if (this.state.phase !== "bidding") return;
      const amounts = this.parseBidAmounts(raw);
      if (!amounts) {
        client.send("error_bid", { reason: "invalid_payload" });
        return;
      }
      const available = this.pointsByUser.get(userId) ?? 0;
      const v = validateBid(
        amounts,
        this.rules.positions_per_round,
        this.rules.min_bid_per_position,
        available,
      );
      if (!v.ok) {
        client.send("error_bid", { reason: v.reason });
        return;
      }
      if (this.pendingBids.has(userId)) {
        client.send("error_bid", { reason: "already_submitted" });
        return;
      }
      this.pendingBids.set(userId, amounts.slice());
      const p = this.state.players.get(userId);
      if (p) p.hasSubmitted = true;
      this.broadcast("bid_received", { userId });

      if (this.allEligibleSubmitted()) {
        this.clearPhaseTimer();
        this.resolveBids();
      }
    });

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(
        `[omok:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`,
      );
      // 1v1: 즉시 상대 승으로 종료. multi: 그냥 leave 하고 게임 계속.
      if (this.state.mode === "1v1") {
        if (this.state.phase !== "ended" && !this.finalized) {
          void this.endGame("forfeit", this.otherUserId(userId));
        }
      } else {
        client.leave();
      }
    });
  }

  // ------------------------------------------------------------
  // 라운드 진행
  // ------------------------------------------------------------
  private startRound(round: number) {
    this.state.currentRound = round;
    this.state.phase = "choosing";
    this.state.lastReveal.clear();
    this.state.currentPositions.clear();
    this.pendingBids.clear();
    for (const [, p] of this.state.players) {
      p.hasSubmitted = false;
      p.lastSpent = 0;
    }

    // 라운드 기본 포인트 지급(이전 이월은 reveal 종료 시 누적되므로 여기서는 base 만 추가).
    // 단, 라운드 1에서는 초기 포인트가 0 이었으므로 base 만큼 지급.
    // 실제 "지급액 = base" 를 pointsBefore 체크를 위해 기록.
    const pointsBefore: Record<string, number> = {};
    for (const uid of this.playerOrderSeats) {
      pointsBefore[uid] = this.pointsByUser.get(uid) ?? 0;
    }
    for (const uid of this.playerOrderSeats) {
      this.pointsByUser.set(
        uid,
        (this.pointsByUser.get(uid) ?? 0) + this.rules.base_points_per_round,
      );
    }

    // 선택자 결정
    const chooser = this.pickChooser(round);
    this.state.chooserUserId = chooser;

    // choose 페이즈 deadline
    const deadlineMs = Date.now() + this.rules.choose_seconds * 1000;
    this.state.deadline = deadlineMs;

    this.broadcast("round_started", {
      round,
      chooserUserId: chooser,
      deadline: deadlineMs,
      basePoints: this.rules.base_points_per_round,
    });

    // 각 클라에게 개인 포인트 전송
    this.broadcastPrivateStates();

    // 라운드 로그 초기화용 임시
    this.roundLog.push({
      round,
      chooserUserId: chooser,
      positions: [],
      bids: {},
      stones: [],
      pointsBefore,
      pointsGranted: Object.fromEntries(
        this.playerOrderSeats.map((u) => [u, this.rules.base_points_per_round]),
      ),
      pointsSpent: Object.fromEntries(this.playerOrderSeats.map((u) => [u, 0])),
      pointsCarryover: Object.fromEntries(this.playerOrderSeats.map((u) => [u, 0])),
    });

    this.schedulePhaseTimeout(deadlineMs, () => {
      // choose 시간 초과 → 서버가 자동으로 랜덤한 연속 위치 선택.
      if (this.state.phase !== "choosing") return;
      const auto = this.pickAutoPositions();
      if (!auto) {
        // 연속 빈 위치 못 찾음 → 라운드 종료 (스킵)
        this.finishRoundNoStones();
        return;
      }
      this.applyChosenPositions(auto);
    });

    // 선택자가 봇이면 스케줄. bidding 봇도 bidding 전환 시 스케줄.
    this.scheduleBotChooserIfTurn();
  }

  private pickChooser(round: number): string {
    const active = this.playerOrderSeats.filter((u) => this.isActive(u));
    if (active.length === 0) return this.playerOrderSeats[0];
    // 라운드 1은 랜덤, 이후는 순환 (active 기준)
    if (round === 1) {
      return active[Math.floor(Math.random() * active.length)];
    }
    // 이전 라운드의 chooser 이후 다음 active 유저
    const prev = this.roundLog[this.roundLog.length - 1]?.chooserUserId;
    if (!prev) return active[0];
    const idx = active.indexOf(prev);
    if (idx === -1) return active[0];
    return active[(idx + 1) % active.length];
  }

  private applyChosenPositions(positions: Coord[]) {
    this.state.phase = "bidding";
    this.state.currentPositions.clear();
    for (const p of positions) {
      const coord = new OmokCoord();
      coord.r = p.r;
      coord.c = p.c;
      this.state.currentPositions.push(coord);
    }
    const log = this.roundLog[this.roundLog.length - 1];
    if (log) log.positions = positions;

    const deadlineMs = Date.now() + this.rules.bid_seconds * 1000;
    this.state.deadline = deadlineMs;

    this.broadcast("positions_chosen", {
      positions,
      deadline: deadlineMs,
    });

    this.schedulePhaseTimeout(deadlineMs, () => {
      if (this.state.phase !== "bidding") return;
      // 배팅 시간 초과 → 미제출자는 최소 배팅으로 자동 처리 (eligible 한 경우에만)
      for (const uid of this.playerOrderSeats) {
        if (this.pendingBids.has(uid)) continue;
        if (!this.isActive(uid)) continue;
        const available = this.pointsByUser.get(uid) ?? 0;
        if (!canBidThisRound(available, this.rules.positions_per_round, this.rules.min_bid_per_position)) {
          continue;
        }
        const defaultAmounts = Array<number>(this.rules.positions_per_round).fill(
          this.rules.min_bid_per_position,
        );
        this.pendingBids.set(uid, defaultAmounts);
        const p = this.state.players.get(uid);
        if (p) p.hasSubmitted = true;
      }
      this.resolveBids();
    });

    // 봇 플레이어 bidding 자동 제출 스케줄
    this.scheduleBotBidders();
  }

  private resolveBids() {
    this.clearPhaseTimer();
    const positions = this.state.currentPositions.toArray().map((c) => ({ r: c.r, c: c.c }));
    const log = this.roundLog[this.roundLog.length - 1];

    const bidsByUser: Record<string, number[]> = {};
    for (const [uid, arr] of this.pendingBids) bidsByUser[uid] = arr;
    if (log) log.bids = bidsByUser;

    const reveals: Array<{
      r: number;
      c: number;
      winnerUserId: string | null;
      winnerAmount: number;
      tied: boolean;
      bidderIds: string[];
      bidderAmounts: number[];
    }> = [];
    const stonePlaced: Array<{ r: number; c: number; userId: string }> = [];

    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      const perPos = new Map<string, number>();
      const bidderIds: string[] = [];
      const bidderAmounts: number[] = [];
      for (const [uid, arr] of this.pendingBids) {
        const a = arr[i] ?? 0;
        perPos.set(uid, a);
        bidderIds.push(uid);
        bidderAmounts.push(a);
      }
      const result = resolvePosition(perPos, {
        chooserUserId: this.state.chooserUserId,
        priorityOrder: this.state.priorityOrder.toArray(),
        tieRule: this.rules.tie_rule,
      });
      let winnerAmount = 0;
      if (result.winnerUserId) {
        winnerAmount = perPos.get(result.winnerUserId) ?? 0;
        // 보드에 돌 배치 (해당 칸이 아직 비어있다면)
        if (this.board[pos.r][pos.c] === null) {
          this.board[pos.r][pos.c] = result.winnerUserId;
          stonePlaced.push({ r: pos.r, c: pos.c, userId: result.winnerUserId });
        }
      }
      reveals.push({
        r: pos.r,
        c: pos.c,
        winnerUserId: result.winnerUserId,
        winnerAmount,
        tied: result.tied,
        bidderIds,
        bidderAmounts,
      });
    }

    // 포인트 차감
    const pointsSpentPerUser: Record<string, number> = {};
    for (const [uid, arr] of this.pendingBids) {
      const spent = arr.reduce((s, a) => s + a, 0);
      pointsSpentPerUser[uid] = spent;
      this.pointsByUser.set(uid, (this.pointsByUser.get(uid) ?? 0) - spent);
      const p = this.state.players.get(uid);
      if (p) p.lastSpent = spent;
    }

    // 이월 계산 (다음 라운드 시작 전까지 포인트에 더해진 것을 state 용으로 처리)
    const carryoverPerUser: Record<string, number> = {};
    for (const uid of this.playerOrderSeats) {
      const unused = this.pointsByUser.get(uid) ?? 0;
      const carry = carryOver(
        unused,
        this.rules.carry_over_ratio_num,
        this.rules.carry_over_ratio_den,
      );
      carryoverPerUser[uid] = carry;
      this.pointsByUser.set(uid, carry);
    }

    // stones 반영
    for (const s of stonePlaced) {
      const stone = new OmokStone();
      stone.r = s.r;
      stone.c = s.c;
      stone.userId = s.userId;
      this.state.stones.push(stone);
      const p = this.state.players.get(s.userId);
      if (p) p.stonesPlaced += 1;
    }

    // reveal state 반영 + broadcast
    this.state.lastReveal.clear();
    for (const r of reveals) {
      const rev = new OmokReveal();
      rev.r = r.r;
      rev.c = r.c;
      rev.winnerUserId = r.winnerUserId ?? "";
      rev.winnerAmount = r.winnerAmount;
      rev.tied = r.tied;
      for (let i = 0; i < r.bidderIds.length; i++) {
        rev.bidderIds.push(r.bidderIds[i]);
        rev.bidderAmounts.push(r.bidderAmounts[i]);
      }
      this.state.lastReveal.push(rev);
    }
    this.state.phase = "reveal";
    this.broadcast("reveal", { reveals, stones: stonePlaced });

    if (log) {
      log.stones = stonePlaced;
      log.pointsSpent = pointsSpentPerUser;
      log.pointsCarryover = carryoverPerUser;
    }

    this.broadcastPrivateStates();

    // 승리 판정
    const winnerCounts = countFives(this.board, this.rules.exact_five);
    if (winnerCounts.size > 0) {
      void this.endGameByFives(winnerCounts);
      return;
    }

    // 최대 라운드 or 보드 포화 체크
    if (this.state.currentRound >= this.rules.max_rounds || this.isBoardFull()) {
      void this.endGame("max_rounds", null);
      return;
    }

    // 2.5초 후 다음 라운드
    this.phaseTimer = this.clock.setTimeout(() => {
      this.startRound(this.state.currentRound + 1);
    }, 2500);
  }

  private finishRoundNoStones() {
    const log = this.roundLog[this.roundLog.length - 1];
    if (log) {
      log.positions = [];
      log.bids = {};
      log.stones = [];
    }
    this.state.phase = "reveal";
    this.broadcast("round_skipped", { round: this.state.currentRound });
    this.phaseTimer = this.clock.setTimeout(() => {
      this.startRound(this.state.currentRound + 1);
    }, 1500);
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------
  private async endGameByFives(counts: Map<string, number>) {
    // 완성한 5목 개수 최대인 유저가 승자. 동점이면 Mode A는 무승부, Mode B는 fiveCount 우선 그다음 stonesPlaced.
    let max = 0;
    for (const v of counts.values()) if (v > max) max = v;
    const tops: string[] = [];
    for (const [uid, v] of counts) if (v === max) tops.push(uid);
    const winner: string | null = tops.length === 1 ? tops[0] : null;
    // fiveCount 기록
    for (const [uid, v] of counts) {
      const p = this.state.players.get(uid);
      if (p) p.fiveCount = v;
    }
    await this.endGame("complete", winner);
  }

  private async endGame(
    reason: "complete" | "forfeit" | "max_rounds",
    winnerId: string | null,
  ) {
    if (this.finalized) return;
    this.finalized = true;
    this.clearPhaseTimer();
    this.state.phase = "ended";
    this.state.endReason = reason;
    this.state.winnerId = winnerId ?? "";

    // 최종 순위 산정: fiveCount 많은 순 → stonesPlaced 많은 순 → userId 사전순
    const rows = this.playerOrderSeats.map((uid) => {
      const p = this.state.players.get(uid);
      return {
        userId: uid,
        fiveCount: p?.fiveCount ?? 0,
        stonesPlaced: p?.stonesPlaced ?? 0,
      };
    });
    rows.sort((a, b) => {
      if (b.fiveCount !== a.fiveCount) return b.fiveCount - a.fiveCount;
      if (b.stonesPlaced !== a.stonesPlaced) return b.stonesPlaced - a.stonesPlaced;
      return a.userId.localeCompare(b.userId);
    });
    const rankByUser = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) rankByUser.set(rows[i].userId, i + 1);
    for (const [uid, p] of this.state.players) {
      p.rank = rankByUser.get(uid) ?? rows.length;
    }

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankByUser, rows);
    } catch (e) {
      console.error(`[omok:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[omok:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      winnerId: winnerId ?? null,
      rankings: rows.map((r) => ({
        userId: r.userId,
        rank: rankByUser.get(r.userId) ?? 0,
        fiveCount: r.fiveCount,
        stonesPlaced: r.stonesPlaced,
      })),
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 30_000);
  }

  private async persistEnd(
    rankByUser: Map<string, number>,
    rows: Array<{ userId: string; fiveCount: number; stonesPlaced: number }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const n = this.playerOrderSeats.length;
    const is1v1 = this.state.mode === "1v1";
    // 연습 세션(봇 포함) 여부 — 모든 포인트 0 + profiles 업데이트 skip.
    const isPractice = isPracticeSession(this.playerOrderSeats);
    // 1v1 은 공동 1위(무승부) 인지 미리 확인해둔다.
    const topCount = Array.from(rankByUser.values()).filter((v) => v === 1).length;
    const tiedAtFirst = is1v1 && topCount >= 2;
    const resultRows = rows.map((r) => {
      const rank = rankByUser.get(r.userId) ?? n;
      const player = this.state.players.get(r.userId);
      const forfeited = player?.forfeited === true;
      const pts = isPractice
        ? 0
        : forfeited
          ? FORFEIT_PENALTY_POINTS
          : is1v1
            ? pointsForRank(rank, 2, { tiedAtFirst })
            : pointsForRank(rank, n);
      return {
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank,
        points_awarded: pts,
        final_score: r.fiveCount,
        payload: { stonesPlaced: r.stonesPlaced, fiveCount: r.fiveCount, forfeited },
      };
    });

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: this.state.winnerId || null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[omok:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error)
        console.error(`[omok:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) point_omok_games final
    {
      const finalBoard: Array<{ r: number; c: number; userId: string }> = [];
      for (let r = 0; r < this.rules.board_size; r++) {
        for (let c = 0; c < this.rules.board_size; c++) {
          const u = this.board[r][c];
          if (u) finalBoard.push({ r, c, userId: u });
        }
      }
      const { error } = await sb
        .from("point_omok_games")
        .update({
          final_board: finalBoard,
          final_rankings: resultRows.map((r) => ({
            userId: r.user_id,
            rank: r.rank,
            fiveCount: r.final_score,
          })),
          ended_at: now,
        })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[omok:${this.roomId}] point_omok_games update:`, error.message);
    }

    // 4) point_omok_rounds bulk insert
    if (this.roundLog.length > 0) {
      const rows = this.roundLog.map((r) => ({
        session_id: this.state.sessionId,
        round: r.round,
        chooser_user_id: r.chooserUserId,
        positions: r.positions,
        bids: r.bids,
        stone_placements: r.stones,
        points_before: r.pointsBefore,
        points_granted: r.pointsGranted,
        points_spent: r.pointsSpent,
        points_carryover: r.pointsCarryover,
      }));
      const { error } = await sb.from("point_omok_rounds").insert(rows);
      if (error) console.error(`[omok:${this.roomId}] point_omok_rounds insert:`, error.message);
    }

    // 5) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[omok:${this.roomId}] rooms update:`, error.message);
    }

    // 6) profiles — 포인트/승패 반영. 연습 세션이면 skip.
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

    return resultRows.map((r) => ({ userId: r.user_id, pointsAwarded: r.points_awarded }));
  }

  // ------------------------------------------------------------
  // 봇 AI
  // ------------------------------------------------------------

  /** choosing phase: chooserUserId 가 봇이면 생각 시간 후 자동으로 3연속 빈 셀 선택. */
  private scheduleBotChooserIfTurn() {
    if (this.state.phase !== "choosing") return;
    const chooser = this.state.chooserUserId;
    if (!isBotUserId(chooser)) return;
    this.clock.setTimeout(() => {
      if (this.state.phase !== "choosing") return;
      if (this.state.chooserUserId !== chooser) return;
      const positions = this.botPickPositions();
      if (!positions) {
        // 서버의 기존 phase timeout 로직이 pickAutoPositions / finishRoundNoStones 처리.
        return;
      }
      const check = validateContiguousTriple(
        this.board,
        positions,
        this.rules.positions_per_round,
      );
      if (!check.ok) return;
      this.applyChosenPositions(positions);
    }, botThinkDelay());
  }

  /** bidding phase: 각 봇이 생각 시간 후 자동 bid 제출. */
  private scheduleBotBidders() {
    if (this.state.phase !== "bidding") return;
    for (const uid of this.playerOrderSeats) {
      if (!isBotUserId(uid)) continue;
      if (this.pendingBids.has(uid)) continue;
      if (!this.isActive(uid)) continue;
      this.clock.setTimeout(() => {
        if (this.state.phase !== "bidding") return;
        if (this.pendingBids.has(uid)) return;
        this.botSubmitBid(uid);
      }, botThinkDelay());
    }
  }

  /**
   * 봇 heuristic (고수 수준):
   *   - 보드에서 3연속 빈 셀을 가로/세로/대각선으로 전체 스캔.
   *   - 각 라인마다 "자기 돌이 라인의 3칸 근처(2칸 이내)에 얼마나 있는지" 점수.
   *   - 점수 desc → 랜덤 타이브레이크로 고른다. (오목 완성 potential 극대화)
   *   - 실패 시 폴백: 기존 랜덤 스캔 결과.
   */
  private botPickPositions(chooserUserId?: string): Coord[] | null {
    const size = this.rules.board_size;
    const k = this.rules.positions_per_round;
    const myId = chooserUserId ?? this.state.chooserUserId;
    const dirs: Array<[number, number]> = [
      [0, 1],
      [1, 0],
      [1, 1],
      [1, -1],
    ];

    type Line = { line: Coord[]; score: number };
    const scored: Line[] = [];

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        for (const [dr, dc] of dirs) {
          const line: Coord[] = [];
          let ok = true;
          for (let i = 0; i < k; i++) {
            const rr = r + dr * i;
            const cc = c + dc * i;
            if (rr < 0 || rr >= size || cc < 0 || cc >= size) {
              ok = false;
              break;
            }
            if (this.board[rr][cc] !== null) {
              ok = false;
              break;
            }
            line.push({ r: rr, c: cc });
          }
          if (!ok) continue;

          // 점수: 라인 3칸의 2칸 반경 안에 자기 돌이 몇 개 있는가.
          let myNearby = 0;
          for (const p of line) {
            for (let dr2 = -2; dr2 <= 2; dr2++) {
              for (let dc2 = -2; dc2 <= 2; dc2++) {
                if (dr2 === 0 && dc2 === 0) continue;
                const rr = p.r + dr2;
                const cc = p.c + dc2;
                if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
                if (this.board[rr][cc] === myId) myNearby += 1;
              }
            }
          }
          scored.push({ line, score: myNearby });
        }
      }
    }

    if (scored.length === 0) return null;

    // 최고 점수 묶음에서 랜덤 선택.
    scored.sort((a, b) => b.score - a.score);
    const topScore = scored[0].score;
    const top = scored.filter((s) => s.score === topScore);
    return top[Math.floor(Math.random() * top.length)].line;
  }

  /**
   * 봇 bid (고수 수준):
   *   - 3위치 각각에 대해 "봇이 그 칸을 차지하면 5목에 얼마나 가까워지는가" 점수화.
   *     (4방향 × 각 방향 4칸 이내 자기 돌 수를 더함)
   *   - 랭킹: 최고 가치 60%, 2위 30%, 3위 min_bid.
   *   - 남은 포인트를 효율적으로 집중 투자.
   */
  private botSubmitBid(userId: string) {
    const k = this.rules.positions_per_round;
    const minBid = this.rules.min_bid_per_position;
    const available = this.pointsByUser.get(userId) ?? 0;
    if (!canBidThisRound(available, k, minBid)) return;

    const positions = this.state.currentPositions
      .toArray()
      .map((c) => ({ r: c.r, c: c.c }));
    const size = this.rules.board_size;

    // 각 위치의 "5목 potential" 점수.
    const dirs: Array<[number, number]> = [
      [0, 1],
      [1, 0],
      [1, 1],
      [1, -1],
    ];
    const scores: number[] = positions.map((pos) => {
      let total = 0;
      for (const [dr, dc] of dirs) {
        for (const sign of [-1, 1]) {
          for (let step = 1; step <= 4; step++) {
            const rr = pos.r + dr * step * sign;
            const cc = pos.c + dc * step * sign;
            if (rr < 0 || rr >= size || cc < 0 || cc >= size) break;
            const cell = this.board[rr][cc];
            if (cell === userId) total += 1;
            else if (cell !== null) break; // 상대 돌 만나면 그쪽 방향은 블록.
          }
        }
      }
      return total;
    });

    // 랭킹 index (score desc, tie → index asc).
    const order = positions.map((_, i) => i);
    order.sort((a, b) => scores[b] - scores[a] || a - b);

    const amounts: number[] = Array<number>(k).fill(minBid);
    // 전부 min_bid 로 먼저 예약한 상태에서 추가 분배 가능한 예산.
    const budgetAbove = available - minBid * k;
    if (budgetAbove > 0 && k >= 1) {
      // 60% / 30% / (0+min) 분배. k 가 3 인 기본 룰 가정이지만 일반화.
      const ratios = k === 1 ? [1] : k === 2 ? [0.6, 0.3] : [0.6, 0.3, 0];
      // ratios 합이 1 이하. 나머지는 min_bid 로 남음.
      let left = budgetAbove;
      for (let rankIdx = 0; rankIdx < k; rankIdx++) {
        const posIdx = order[rankIdx];
        const ratio = ratios[rankIdx] ?? 0;
        if (ratio <= 0 || rankIdx === k - 1) continue;
        let add = Math.floor(budgetAbove * ratio);
        if (add > left) add = left;
        amounts[posIdx] = minBid + add;
        left -= add;
      }
      // 나머지 left 는 1위에게 몰아줌 (예산 낭비 방지).
      if (left > 0) {
        const bestIdx = order[0];
        amounts[bestIdx] += left;
      }
    }

    const v = validateBid(amounts, k, minBid, available);
    if (!v.ok) {
      // fallback: 전부 최소값
      const fallback = Array<number>(k).fill(minBid);
      this.pendingBids.set(userId, fallback);
    } else {
      this.pendingBids.set(userId, amounts);
    }
    const p = this.state.players.get(userId);
    if (p) p.hasSubmitted = true;
    this.broadcast("bid_received", { userId });
    if (this.allEligibleSubmitted()) {
      this.clearPhaseTimer();
      this.resolveBids();
    }
  }

  // ------------------------------------------------------------
  // 헬퍼
  // ------------------------------------------------------------

  private clearPhaseTimer() {
    if (this.phaseTimer) {
      this.phaseTimer.clear();
      this.phaseTimer = undefined;
    }
  }

  private schedulePhaseTimeout(deadlineMs: number, fn: () => void) {
    this.clearPhaseTimer();
    const delay = Math.max(50, deadlineMs - Date.now());
    this.phaseTimer = this.clock.setTimeout(fn, delay);
  }

  private broadcastPrivateStates() {
    for (const client of this.clients) {
      const uid = this.userIdOf(client);
      if (!uid) continue;
      this.sendPrivateState(client, uid);
    }
  }

  private sendPrivateState(client: Client, userId: string) {
    client.send("private_state", {
      points: this.pointsByUser.get(userId) ?? 0,
    });
  }

  private allSeatsConnected(): boolean {
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (!p?.connected) return false;
    }
    return true;
  }

  private allEligibleSubmitted(): boolean {
    for (const uid of this.playerOrderSeats) {
      if (!this.isActive(uid)) continue;
      const available = this.pointsByUser.get(uid) ?? 0;
      if (!canBidThisRound(available, this.rules.positions_per_round, this.rules.min_bid_per_position)) {
        continue;
      }
      if (!this.pendingBids.has(uid)) return false;
    }
    return true;
  }

  private isActive(userId: string): boolean {
    const p = this.state.players.get(userId);
    return !!p && p.connected;
  }

  private otherUserId(userId: string): string {
    return this.playerOrderSeats.find((u) => u !== userId) ?? "";
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }

  private isBoardFull(): boolean {
    for (let r = 0; r < this.rules.board_size; r++) {
      for (let c = 0; c < this.rules.board_size; c++) {
        if (this.board[r][c] === null) return false;
      }
    }
    return true;
  }

  private parsePositions(raw: unknown): Coord[] | null {
    if (!raw || typeof raw !== "object") return null;
    const arr = (raw as { positions?: unknown }).positions;
    if (!Array.isArray(arr)) return null;
    const out: Coord[] = [];
    for (const p of arr) {
      if (!p || typeof p !== "object") return null;
      const r = (p as { r?: unknown }).r;
      const c = (p as { c?: unknown }).c;
      if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
      out.push({ r: r as number, c: c as number });
    }
    return out;
  }

  private parseBidAmounts(raw: unknown): number[] | null {
    if (!raw || typeof raw !== "object") return null;
    const arr = (raw as { amounts?: unknown }).amounts;
    if (!Array.isArray(arr)) return null;
    for (const a of arr) {
      if (!Number.isInteger(a)) return null;
    }
    return arr as number[];
  }

  private pickAutoPositions(): Coord[] | null {
    // 서버 자동 선택: 빈 셀 중 3연속 가능한 임의 지점. 가로 우선.
    const size = this.rules.board_size;
    const k = this.rules.positions_per_round;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c + k <= size; c++) {
        let ok = true;
        for (let i = 0; i < k; i++) if (this.board[r][c + i] !== null) { ok = false; break; }
        if (ok) return Array.from({ length: k }, (_, i) => ({ r, c: c + i }));
      }
    }
    for (let c = 0; c < size; c++) {
      for (let r = 0; r + k <= size; r++) {
        let ok = true;
        for (let i = 0; i < k; i++) if (this.board[r + i][c] !== null) { ok = false; break; }
        if (ok) return Array.from({ length: k }, (_, i) => ({ r: r + i, c }));
      }
    }
    return null;
  }
}
