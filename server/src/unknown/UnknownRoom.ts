import { Client, Delayed, Room } from "colyseus";
import { UnknownPlayerState, UnknownState } from "./schema/UnknownState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, isPracticeSession, pointsForRank } from "../lib/tournament/scoring";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import {
  initialCube,
  rollCube,
  type Cube,
  type CubeColor,
  type Direction,
} from "./rules/cube";
import {
  boardSizeForPlayers,
  generateBoard,
  hasThreeInLine,
  inBounds,
  perimeterCells,
  stepOf,
  type BoardGrid,
  type CellColor,
} from "./rules/board";
import {
  colorChangeCandidates,
  defaultExileDestination,
  exileCandidates,
  moveOtherTargets,
  pickDirectionToward,
  shouldExile as pureShouldExile,
  type PlayerSnapshot,
} from "./rules/choice";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

type RulesSnapshot = {
  mode: "custom";
  practice_rounds: number;
  turn_seconds: number;
  max_rounds: number;
  max_moves_per_turn: number;
  exile_threshold: number;
  penalty_points: number;
  enabled_rules: number[];
  reveal_order: number[];
  push_at_edge: "block" | "wrap" | "drop";
};

/**
 * 언노운 룸(unknown_v1).
 *   - 4~6인 CUSTOM 개인전. 중앙 골인 지점 도달 우승.
 *   - 8개 히든 룰 중 enabled_rules 만 적용. 라운드마다 reveal_order 순서로 1개씩 공개.
 *   - 선택 UI (색 변경/다른 말 이동/추방 목적지) 는 P1 서버 자동 결정. P2에서 UI 추가 예정.
 *   - 무한 루프 방지: 한 턴 최대 max_moves_per_turn 번(기본 10) 이동.
 */
export class UnknownRoom extends Room<UnknownState> {
  state = new UnknownState();
  maxClients = 6;
  autoDispose = true;

  private started = false;
  private finalized = false;

  private rules!: RulesSnapshot;
  private playerOrderSeats: string[] = [];
  private cells: BoardGrid = [];
  private cubes = new Map<string, Cube>();
  /** 이번 턴을 유발한 플레이어(현재 턴 소유자)의 userId. */
  private turnPlayerId = "";
  private phaseTimer?: Delayed;
  /**
   * 턴 효과 체인의 다음 처리 단계.
   *   1: 룰 1 (본인 추방)
   *   2: 룰 4/5 (색 변경)
   *   3: 룰 6/7 (다른 말 이동)
   *   4: 룰 8 (추가 이동)
   *   5: 턴 종료
   * 0 은 "체인 없음" (초기값 / 추가 이동 대기 중).
   */
  private pendingPhaseStep = 0;

  /** 선택 UI timeout (ms). 타임아웃 시 기본값으로 자동 적용. */
  private static readonly CHOICE_TIMEOUT_MS = 15_000;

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
    if (session.game_type !== "unknown_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrderSeats = (session.player_order ?? []) as string[];
    const n = this.playerOrderSeats.length;
    if (n < 4 || n > 6) throw new Error(`unknown requires 4..6 players, got ${n}`);
    this.maxClients = n;

    const { data: ruleRow } = await sb
      .from("unknown_rules")
      .select("*")
      .eq("mode", "custom")
      .maybeSingle();
    if (!ruleRow) throw new Error("rules not found for mode=custom");

    this.rules = {
      mode: "custom",
      practice_rounds: ruleRow.practice_rounds as number,
      turn_seconds: ruleRow.turn_seconds as number,
      max_rounds: ruleRow.max_rounds as number,
      max_moves_per_turn: ruleRow.max_moves_per_turn as number,
      exile_threshold: ruleRow.exile_threshold as number,
      penalty_points: ruleRow.penalty_points as number,
      enabled_rules: ruleRow.enabled_rules as number[],
      reveal_order: ruleRow.reveal_order as number[],
      push_at_edge: ruleRow.push_at_edge as "block" | "wrap" | "drop",
    };

    const size = boardSizeForPlayers(n);
    const seed = Math.floor(Math.random() * 0x7fffffff);
    const { cells, goal } = generateBoard(size, seed);
    this.cells = cells;

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id as string;
    this.state.boardSize = size;
    this.state.goalR = goal.r;
    this.state.goalC = goal.c;
    this.state.maxRounds = this.rules.max_rounds;
    this.state.exileThreshold = this.rules.exile_threshold;
    this.state.turnSeconds = this.rules.turn_seconds;
    this.state.maxMovesPerTurn = this.rules.max_moves_per_turn;
    // cells flat array
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) this.state.cells.push(cells[r][c]);
    }
    for (const rn of this.rules.enabled_rules) this.state.enabledRules.push(rn);
    for (const rn of this.rules.reveal_order) this.state.revealOrder.push(rn);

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

    // 플레이어 상태 초기화 + 시작 위치 자동 배정 (perimeter 중 빈 셀, 균등 간격)
    const perimeter = perimeterCells(size).filter(
      (p) => !(p.r === goal.r && p.c === goal.c),
    );
    // 균등 간격 샘플링: step = floor(len / n)
    const step = Math.max(1, Math.floor(perimeter.length / n));
    const startOffset = Math.floor(Math.random() * perimeter.length);
    for (let i = 0; i < n; i++) {
      const uid = this.playerOrderSeats[i];
      const startIdx = (startOffset + i * step) % perimeter.length;
      const sp = perimeter[startIdx];
      const ps = new UnknownPlayerState();
      ps.userId = uid;
      ps.nickname = profileById.get(uid)?.nickname ?? "익명";
      ps.avatarUrl = profileById.get(uid)?.avatar ?? "";
      ps.turnOrder = i + 1;
      ps.r = sp.r;
      ps.c = sp.c;
      const cube = initialCube();
      ps.top = cube.top;
      ps.bottom = cube.bottom;
      ps.north = cube.north;
      ps.south = cube.south;
      ps.east = cube.east;
      ps.west = cube.west;
      ps.connected = false;
      this.state.players.set(uid, ps);
      this.state.playerOrder.push(uid);
      this.cubes.set(uid, cube);
    }

    // unknown_games 스냅샷
    await sb.from("unknown_games").insert({
      session_id: session.id,
      mode: "custom",
      rules_snapshot: this.rules,
      board_size: size,
      board_cells: cells,
      goal_row: goal.r,
      goal_col: goal.c,
      player_order: this.playerOrderSeats,
    });

    this.setupMessages();

    // 봇 자동 참가
    await this.autoJoinBots();
  }

  /**
   * player_order 에 있는 봇 user_id 들 connected=true.
   * 봇만으로 구성될 리는 없음(4~6인), 사람 중 마지막 접속 시 startGame.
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
        `[unknown:${this.roomId}] bot joined ${p.nickname}(${botId.slice(0, 8)})`,
      );
    }
    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      this.startGame();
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

    if (!this.started && this.allSeatsConnected()) {
      this.started = true;
      this.startGame();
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
      // 재접속 실패 → 해당 플레이어 자동 패스 처리는 턴 타이머에서 다룸
    }
  }

  async onDispose() {
    this.clearPhaseTimer();
    console.log(`[unknown:${this.roomId}] disposed session=${this.state.sessionId}`);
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

  private setupMessages() {
    this.onMessage("move", (client, raw: unknown) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      if (this.state.phase !== "playing") return;
      if (this.state.currentPlayerId !== userId) return;
      // pending choice 중에는 move 거부 — 선택 완료되거나 타임아웃되어야 다음 move.
      if (this.state.pendingChoice !== "none") return;
      const dir = this.parseDirection(raw);
      if (!dir) return;
      this.executeTurnMove(userId, dir);
    });

    this.onMessage("choose", (client, raw: unknown) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      if (this.state.phase !== "playing") return;
      if (this.state.pendingChoicePlayerId !== userId) return;
      this.handleChoose(userId, raw);
    });

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(
        `[unknown:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`,
      );
      // 다인 전: 그냥 leave, 게임은 계속.
      client.leave();
    });
  }

  // ------------------------------------------------------------
  // 게임 진행
  // ------------------------------------------------------------
  private startGame() {
    this.state.phase = "playing";
    this.state.currentRound = 1;
    this.state.movesThisTurn = 0;
    this.startTurn(this.playerOrderSeats[0]);
  }

  private startTurn(userId: string) {
    this.state.currentPlayerId = userId;
    this.state.movesThisTurn = 0;
    this.turnPlayerId = userId;
    this.pendingPhaseStep = 0;
    this.clearChoice();
    const deadline = Date.now() + this.state.turnSeconds * 1000;
    this.state.turnDeadline = deadline;

    this.schedulePhaseTimeout(deadline, () => {
      if (this.state.phase !== "playing" || this.state.currentPlayerId !== userId) return;
      // 타임아웃 → 턴 스킵
      this.logMove(userId, "timeout", null, {});
      this.broadcast("turn_timeout", { userId });
      this.endTurn();
    });

    this.broadcast("turn_started", { userId, round: this.state.currentRound, deadline });
    this.scheduleBotTurnIfBot(userId);
  }

  private executeTurnMove(userId: string, dir: Direction) {
    if (this.state.movesThisTurn >= this.state.maxMovesPerTurn) {
      this.broadcast("move_limit_reached", { userId });
      this.endTurn();
      return;
    }
    this.state.movesThisTurn += 1;

    const p = this.state.players.get(userId);
    if (!p || p.finished) return;

    const { dr, dc } = stepOf(dir);
    const nr = p.r + dr;
    const nc = p.c + dc;
    const size = this.state.boardSize;

    // 보드 밖: push_at_edge=block 기본 → 이동 불가
    if (!inBounds(size, nr, nc)) {
      this.broadcast("move_blocked", { userId, reason: "out_of_bounds" });
      // 턴은 계속 진행 (다른 방향 선택 가능) — 그러나 추가 이동도 1회 소모
      // 단순화: 추가 이동 소모 없이 그대로. 다시 시도 가능.
      this.state.movesThisTurn -= 1;
      return;
    }

    // 다른 말 있나? 있으면 push
    const occupant = this.playerAt(nr, nc);
    if (occupant) {
      const pr = nr + dr;
      const pc = nc + dc;
      if (!inBounds(size, pr, pc)) {
        // 밀 방향이 보드 밖 → block
        this.broadcast("move_blocked", { userId, reason: "push_out_of_bounds" });
        this.state.movesThisTurn -= 1;
        return;
      }
      if (this.playerAt(pr, pc)) {
        // 연쇄 밀기는 금지 (히든 룰 3의 배경: 밀려난 말은 "그 다음 칸에 또 말이 있으면 밀 수 없음")
        this.broadcast("move_blocked", { userId, reason: "push_chain" });
        this.state.movesThisTurn -= 1;
        return;
      }
      // push 실행 — 큐브 회전도 적용
      const pushed = this.state.players.get(occupant);
      const pushedCube = this.cubes.get(occupant);
      if (pushed && pushedCube) {
        pushed.r = pr;
        pushed.c = pc;
        const rolled = rollCube(pushedCube, dir);
        this.cubes.set(occupant, rolled);
        this.applyCubeToState(occupant, rolled);
        this.logMove(occupant, "push", dir, { from: { r: nr, c: nc }, to: { r: pr, c: pc } });
        // 히든 룰 1 (흰색 추방) 은 밀려난 말에도 적용 (룰 3 예외) — 밀려난 플레이어는 자동 결정.
        this.checkExileAuto(occupant);
      }
    }

    // 본인 이동
    p.r = nr;
    p.c = nc;
    const cube = this.cubes.get(userId)!;
    const rolled = rollCube(cube, dir);
    this.cubes.set(userId, rolled);
    this.applyCubeToState(userId, rolled);
    this.logMove(userId, "basic_move", dir, { from: { r: p.r - dr, c: p.c - dc }, to: { r: nr, c: nc } });

    // 골인 체크 (추방보다 우선)
    if (nr === this.state.goalR && nc === this.state.goalC) {
      p.finished = true;
      p.finishedAtTurn = this.state.movesThisTurn;
      this.broadcast("goal_reached", { userId });
      void this.endGame("goal", userId);
      return;
    }

    // 효과 체인 시작 — 룰 1 (본인 추방) 부터.
    this.pendingPhaseStep = 1;
    this.continueTurnChain(userId);
  }

  /**
   * 턴 효과 체인. pendingPhaseStep 에 따라 순차 처리.
   * 선택 UI 가 필요한 단계에서는 pendingChoice 를 세팅하고 리턴 — choose 수신 또는 타임아웃 후 다시 호출.
   */
  private continueTurnChain(userId: string) {
    const p = this.state.players.get(userId);
    if (!p || p.finished) return;
    if (this.state.phase !== "playing") return;

    const snap = this.toPlayerSnapshot(p);
    const snapsMap = this.snapshotPlayers();
    const snapsArr = Array.from(snapsMap.values());
    const colorAtCb = (rr: number, cc: number) => this.topColorAt(rr, cc, userId);

    // Step 1: 룰 1 — 본인 추방
    if (this.pendingPhaseStep === 1) {
      this.pendingPhaseStep = 2;
      if (this.ruleEnabled(1) && pureShouldExile(snap, this.cells)) {
        const free = exileCandidates(snap, snapsArr, this.state.boardSize, {
          r: this.state.goalR,
          c: this.state.goalC,
        });
        if (free.length >= 2) {
          this.beginExileChoice(userId, free);
          return;
        }
        if (free.length === 1) {
          this.applyExile(userId, free[0]);
        } else {
          // 매우 드문 fallback — 외곽 전부 점유
          const perim = perimeterCells(this.state.boardSize).filter(
            (pp) => !(pp.r === this.state.goalR && pp.c === this.state.goalC),
          );
          if (perim.length > 0) this.applyExile(userId, perim[0]);
        }
      }
    }

    // Step 2: 룰 4/5 — 색 변경
    if (this.pendingPhaseStep === 2) {
      this.pendingPhaseStep = 3;
      if (this.ruleEnabled(4) && this.ruleEnabled(5)) {
        const candidates = colorChangeCandidates(snap, this.cells, colorAtCb);
        if (candidates.length >= 2) {
          this.beginColorChoice(userId, candidates);
          return;
        }
        if (candidates.length === 1) {
          this.applyColorChange(userId, candidates[0]);
        }
      }
    }

    // Step 3: 룰 6/7 — 다른 말 이동
    if (this.pendingPhaseStep === 3) {
      this.pendingPhaseStep = 4;
      if (this.ruleEnabled(6)) {
        const result = moveOtherTargets(
          snap,
          this.playerOrderSeats,
          snapsMap,
          this.cells,
          colorAtCb,
          { yellowSpecialEnabled: this.ruleEnabled(7) },
        );
        if (result.targets.length >= 2) {
          this.beginMoveOtherChoice(userId, result.targets, result.kind as "move_other" | "move_other_yellow");
          return;
        }
        if (result.targets.length === 1) {
          this.applyMoveOther(userId, result.targets[0]);
        }
      }
    }

    // Step 4: 룰 8 — 추가 이동
    if (this.pendingPhaseStep === 4) {
      this.pendingPhaseStep = 5;
      if (this.ruleEnabled(8)) {
        const curTop = (p.top as CubeColor) ?? "white";
        const line = hasThreeInLine(
          this.cells,
          { r: p.r, c: p.c },
          curTop,
          "white",
          (rr, cc) => this.topColorAt(rr, cc, userId),
        );
        if (line) {
          this.broadcast("extra_move", { userId });
          const deadline = Date.now() + this.state.turnSeconds * 1000;
          this.state.turnDeadline = deadline;
          this.schedulePhaseTimeout(deadline, () => {
            if (this.state.phase !== "playing" || this.state.currentPlayerId !== userId) return;
            this.endTurn();
          });
          this.pendingPhaseStep = 0; // 추가 이동 대기 상태
          return;
        }
      }
    }

    // Step 5: 턴 종료
    if (this.pendingPhaseStep === 5) {
      this.pendingPhaseStep = 0;
      this.endTurn();
    }
  }

  // ------------------------------------------------------------
  // 룰 효과 적용 (applyExile / applyColorChange / applyMoveOther)
  // ------------------------------------------------------------
  private applyExile(userId: string, dest: { r: number; c: number }) {
    const p = this.state.players.get(userId);
    if (!p) return;
    p.r = dest.r;
    p.c = dest.c;
    p.exileCount += 1;
    this.logMove(userId, "exile", null, { to: dest, exileCount: p.exileCount });
    this.broadcast("exiled", { userId, to: dest });

    if (this.ruleEnabled(2) && p.exileCount >= this.state.exileThreshold && !p.penaltyApplied) {
      const alreadyPenalized = this.playerOrderSeats.filter(
        (u) => this.state.players.get(u)?.penaltyApplied,
      ).length;
      if (alreadyPenalized < 2) {
        p.penaltyApplied = true;
        this.logMove(userId, "exile", null, { penalty_applied: true });
        this.broadcast("penalty_applied", { userId });
      }
    }
  }

  private applyColorChange(userId: string, color: CubeColor) {
    const cur = this.cubes.get(userId);
    if (!cur) return;
    const changed: Cube = { ...cur, top: color };
    this.cubes.set(userId, changed);
    this.applyCubeToState(userId, changed);
    this.logMove(userId, "color_change", null, { to: color });
    this.broadcast("color_changed", { userId, to: color });
  }

  private applyMoveOther(byUserId: string, targetId: string) {
    const tp = this.state.players.get(targetId);
    if (!tp || tp.finished) return;
    const dir = pickDirectionToward(
      { r: tp.r, c: tp.c },
      { r: this.state.goalR, c: this.state.goalC },
    );
    if (!dir) return;
    const applied = this.applyPushLike(targetId, dir);
    if (applied) {
      this.logMove(byUserId, "move_other", dir, { target: targetId });
      this.broadcast("moved_other", { byUserId, targetUserId: targetId, dir });
    }
  }

  /** push 당한 플레이어의 자동 추방 처리 (선택 UI 없음, 가장 먼 셀). */
  private checkExileAuto(userId: string) {
    if (!this.ruleEnabled(1)) return;
    const p = this.state.players.get(userId);
    if (!p) return;
    const snap = this.toPlayerSnapshot(p);
    if (!pureShouldExile(snap, this.cells)) return;
    const free = exileCandidates(
      snap,
      Array.from(this.snapshotPlayers().values()),
      this.state.boardSize,
      { r: this.state.goalR, c: this.state.goalC },
    );
    let dest = defaultExileDestination({ r: p.r, c: p.c }, free);
    if (!dest) {
      const perim = perimeterCells(this.state.boardSize).filter(
        (pp) => !(pp.r === this.state.goalR && pp.c === this.state.goalC),
      );
      if (perim.length > 0) dest = perim[0];
    }
    if (dest) this.applyExile(userId, dest);
  }

  // ------------------------------------------------------------
  // 선택 UI (choose) — pending 세팅 + 타임아웃 자동 적용
  // ------------------------------------------------------------
  private beginExileChoice(userId: string, free: Array<{ r: number; c: number }>) {
    this.state.pendingChoice = "exile_destination";
    this.state.pendingChoicePlayerId = userId;
    this.state.choiceColors.clear();
    this.state.choiceTargets.clear();
    this.state.choiceCells.clear();
    const size = this.state.boardSize;
    for (const cell of free) this.state.choiceCells.push(cell.r * size + cell.c);
    const deadline = Date.now() + UnknownRoom.CHOICE_TIMEOUT_MS;
    this.state.choiceDeadline = deadline;
    this.broadcast("choice_begin", { kind: "exile_destination", playerId: userId, deadline });
    this.schedulePhaseTimeout(deadline, () => {
      if (
        this.state.pendingChoice !== "exile_destination" ||
        this.state.pendingChoicePlayerId !== userId
      )
        return;
      const p = this.state.players.get(userId);
      const dest = p
        ? defaultExileDestination({ r: p.r, c: p.c }, free) ?? free[0]
        : free[0];
      this.resolveExileChoice(userId, dest);
    });
    // 봇이면 생각 시간 후 — 골에서 가장 가까운 셀로 추방 (손해 최소화)
    if (isBotUserId(userId) && free.length > 0) {
      this.clock.setTimeout(() => {
        if (
          this.state.pendingChoice !== "exile_destination" ||
          this.state.pendingChoicePlayerId !== userId
        )
          return;
        const dest = this.pickBestExileForSelf(free);
        this.resolveExileChoice(userId, dest);
      }, botThinkDelay());
    }
  }

  private beginColorChoice(userId: string, candidates: CubeColor[]) {
    this.state.pendingChoice = "color_change";
    this.state.pendingChoicePlayerId = userId;
    this.state.choiceColors.clear();
    this.state.choiceTargets.clear();
    this.state.choiceCells.clear();
    for (const c of candidates) this.state.choiceColors.push(c);
    const deadline = Date.now() + UnknownRoom.CHOICE_TIMEOUT_MS;
    this.state.choiceDeadline = deadline;
    this.broadcast("choice_begin", { kind: "color_change", playerId: userId, deadline });
    this.schedulePhaseTimeout(deadline, () => {
      if (
        this.state.pendingChoice !== "color_change" ||
        this.state.pendingChoicePlayerId !== userId
      )
        return;
      this.resolveColorChoice(userId, candidates[0]);
    });
    if (isBotUserId(userId) && candidates.length > 0) {
      this.clock.setTimeout(() => {
        if (
          this.state.pendingChoice !== "color_change" ||
          this.state.pendingChoicePlayerId !== userId
        )
          return;
        // 흰색 회피 (룰 1), 그 외에는 첫 후보.
        const nonWhite = candidates.filter((c) => c !== "white");
        const pick = nonWhite.length > 0 ? nonWhite[0] : candidates[0];
        this.resolveColorChoice(userId, pick);
      }, botThinkDelay());
    }
  }

  private beginMoveOtherChoice(
    userId: string,
    targets: string[],
    kind: "move_other" | "move_other_yellow",
  ) {
    this.state.pendingChoice = kind;
    this.state.pendingChoicePlayerId = userId;
    this.state.choiceColors.clear();
    this.state.choiceTargets.clear();
    this.state.choiceCells.clear();
    for (const t of targets) this.state.choiceTargets.push(t);
    const deadline = Date.now() + UnknownRoom.CHOICE_TIMEOUT_MS;
    this.state.choiceDeadline = deadline;
    this.broadcast("choice_begin", { kind, playerId: userId, deadline });
    this.schedulePhaseTimeout(deadline, () => {
      if (this.state.pendingChoice !== kind || this.state.pendingChoicePlayerId !== userId) return;
      this.resolveMoveOtherChoice(userId, targets[0]);
    });
    if (isBotUserId(userId) && targets.length > 0) {
      this.clock.setTimeout(() => {
        if (
          this.state.pendingChoice !== kind ||
          this.state.pendingChoicePlayerId !== userId
        )
          return;
        // 골에 가장 가까운 상대를 "밀어내" 방해 (골 반대 방향으로 밀리므로 우리에게 유리)
        const best = this.pickClosestOpponentToGoal(targets);
        this.resolveMoveOtherChoice(userId, best);
      }, botThinkDelay());
    }
  }

  /** 봇 — 본인 추방 목적지 선택. 골과 가장 가까운 셀 선호 (손실 최소). */
  private pickBestExileForSelf(
    free: Array<{ r: number; c: number }>,
  ): { r: number; c: number } {
    const gR = this.state.goalR;
    const gC = this.state.goalC;
    let best = free[0];
    let bestD = Number.POSITIVE_INFINITY;
    for (const cell of free) {
      const d = Math.max(Math.abs(cell.r - gR), Math.abs(cell.c - gC));
      if (d < bestD) {
        bestD = d;
        best = cell;
      }
    }
    return best;
  }

  /** 봇 — 상대 이동 대상 선택. 골에 가장 가까운 상대를 방해 우선. */
  private pickClosestOpponentToGoal(targets: string[]): string {
    const gR = this.state.goalR;
    const gC = this.state.goalC;
    let best = targets[0];
    let bestD = Number.POSITIVE_INFINITY;
    for (const uid of targets) {
      const p = this.state.players.get(uid);
      if (!p) continue;
      const d = Math.max(Math.abs(p.r - gR), Math.abs(p.c - gC));
      if (d < bestD) {
        bestD = d;
        best = uid;
      }
    }
    return best;
  }

  private handleChoose(userId: string, raw: unknown) {
    if (!raw || typeof raw !== "object") return;
    const val = (raw as { value?: unknown }).value;
    const kind = this.state.pendingChoice;

    if (kind === "exile_destination") {
      if (typeof val !== "number" || !Number.isFinite(val)) return;
      if (!this.state.choiceCells.includes(val)) return;
      const size = this.state.boardSize;
      const dest = { r: Math.floor(val / size), c: val % size };
      this.resolveExileChoice(userId, dest);
      return;
    }
    if (kind === "color_change") {
      if (typeof val !== "string") return;
      if (!this.state.choiceColors.includes(val)) return;
      this.resolveColorChoice(userId, val as CubeColor);
      return;
    }
    if (kind === "move_other" || kind === "move_other_yellow") {
      if (typeof val !== "string") return;
      if (!this.state.choiceTargets.includes(val)) return;
      this.resolveMoveOtherChoice(userId, val);
      return;
    }
  }

  private resolveExileChoice(userId: string, dest: { r: number; c: number }) {
    this.clearChoice();
    this.applyExile(userId, dest);
    this.continueTurnChain(userId);
  }

  private resolveColorChoice(userId: string, color: CubeColor) {
    this.clearChoice();
    this.applyColorChange(userId, color);
    this.continueTurnChain(userId);
  }

  private resolveMoveOtherChoice(userId: string, targetId: string) {
    this.clearChoice();
    this.applyMoveOther(userId, targetId);
    this.continueTurnChain(userId);
  }

  private clearChoice() {
    this.state.pendingChoice = "none";
    this.state.pendingChoicePlayerId = "";
    this.state.choiceColors.clear();
    this.state.choiceTargets.clear();
    this.state.choiceCells.clear();
    this.state.choiceDeadline = 0;
  }

  private endTurn() {
    this.clearPhaseTimer();
    // 다음 플레이어 결정 — 아직 안 끝난 사람 중 다음 순서
    const idx = this.playerOrderSeats.indexOf(this.state.currentPlayerId);
    const n = this.playerOrderSeats.length;
    let nextIdx = -1;
    for (let k = 1; k <= n; k++) {
      const trial = (idx + k) % n;
      const uid = this.playerOrderSeats[trial];
      if (!this.state.players.get(uid)?.finished) {
        nextIdx = trial;
        break;
      }
    }

    if (nextIdx === -1) {
      // 전원 골인 → 종료
      void this.endGame("goal", null);
      return;
    }

    // 라운드 증가: 한 바퀴 돌면 라운드 end + 히든 룰 공개
    if (nextIdx <= idx) {
      this.onRoundEnded();
    }

    if (this.state.phase === "ended") return;
    this.startTurn(this.playerOrderSeats[nextIdx]);
  }

  private onRoundEnded() {
    // 공개할 룰 번호 — reveal_order 중 아직 공개 안 된 첫 번째
    const revealed = new Set(this.state.revealedRules.toArray());
    for (const rn of this.state.revealOrder.toArray()) {
      if (!revealed.has(rn) && this.ruleEnabled(rn)) {
        this.state.revealedRules.push(rn);
        this.broadcast("rule_revealed", { ruleNumber: rn, round: this.state.currentRound });
        break;
      }
    }
    this.state.currentRound += 1;
    if (this.state.currentRound > this.state.maxRounds) {
      void this.endGame("max_rounds", null);
    }
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------
  private async endGame(reason: "goal" | "max_rounds" | "forfeit", winnerId: string | null) {
    if (this.finalized) return;
    this.finalized = true;
    this.clearPhaseTimer();
    this.state.phase = "ended";
    this.state.endReason = reason;
    this.state.winnerId = winnerId ?? "";

    // 순위 산정:
    //  1) 골인한 사람 (finishedAtTurn 오름차순)
    //  2) 나머지 (goal 까지 체비셰프 거리 오름차순)
    //  3) 동점 → turnOrder 오름차순
    const goalR = this.state.goalR;
    const goalC = this.state.goalC;
    const rows = this.playerOrderSeats.map((uid) => {
      const p = this.state.players.get(uid)!;
      const dist = Math.max(Math.abs(p.r - goalR), Math.abs(p.c - goalC));
      return { userId: uid, finished: p.finished, finishedAtTurn: p.finishedAtTurn, dist, turnOrder: p.turnOrder, exileCount: p.exileCount, penaltyApplied: p.penaltyApplied };
    });
    rows.sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.finishedAtTurn - b.finishedAtTurn;
      if (a.dist !== b.dist) return a.dist - b.dist;
      return a.turnOrder - b.turnOrder;
    });
    const rankByUser = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) rankByUser.set(rows[i].userId, i + 1);
    for (const r of rows) {
      const p = this.state.players.get(r.userId);
      if (p) p.rank = rankByUser.get(r.userId) ?? 0;
    }

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(rankByUser, rows);
    } catch (e) {
      console.error(`[unknown:${this.roomId}] persist failed:`, e);
    }

    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[unknown:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      winnerId: winnerId ?? null,
      rankings: rows.map((r) => ({
        userId: r.userId,
        rank: rankByUser.get(r.userId) ?? 0,
        finished: r.finished,
        exileCount: r.exileCount,
        penaltyApplied: r.penaltyApplied,
      })),
      pointsAwarded,
    });
    this.clock.setTimeout(() => this.disconnect(), 30_000);
  }

  private async persistEnd(
    rankByUser: Map<string, number>,
    rows: Array<{
      userId: string;
      finished: boolean;
      finishedAtTurn: number;
      dist: number;
      turnOrder: number;
      exileCount: number;
      penaltyApplied: boolean;
    }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const n = this.playerOrderSeats.length;

    // 연습 세션(봇 포함) 여부 — 모든 포인트 0 + profiles 업데이트 skip.
    const isPractice = isPracticeSession(this.playerOrderSeats);

    const resultRows = rows.map((r) => {
      const rank = rankByUser.get(r.userId) ?? n;
      const player = this.state.players.get(r.userId);
      const forfeited = player?.forfeited === true;
      const raw = pointsForRank(rank, n);
      const penalty = r.penaltyApplied ? this.rules.penalty_points : 0;
      const pts = isPractice ? 0 : forfeited ? FORFEIT_PENALTY_POINTS : raw - penalty;
      return {
        session_id: this.state.sessionId,
        user_id: r.userId,
        rank,
        points_awarded: pts,
        final_score: r.finished ? 1 : 0,
        payload: {
          exileCount: r.exileCount,
          penaltyApplied: r.penaltyApplied,
          penaltyPointsSubtracted: penalty,
          dist: r.dist,
          forfeited,
        },
      };
    });

    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: this.state.winnerId || null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[unknown:${this.roomId}] game_sessions:`, error.message);
    }
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error) console.error(`[unknown:${this.roomId}] game_session_results:`, error.message);
    }
    {
      const finalPositions: Record<string, { r: number; c: number }> = {};
      for (const uid of this.playerOrderSeats) {
        const p = this.state.players.get(uid);
        if (p) finalPositions[uid] = { r: p.r, c: p.c };
      }
      const { error } = await sb
        .from("unknown_games")
        .update({
          final_positions: finalPositions,
          final_rankings: resultRows.map((r) => ({
            userId: r.user_id,
            rank: r.rank,
            points: r.points_awarded,
            payload: r.payload,
          })),
          ended_at: now,
        })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[unknown:${this.roomId}] unknown_games:`, error.message);
    }
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[unknown:${this.roomId}] rooms:`, error.message);
    }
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
  // 헬퍼
  // ------------------------------------------------------------
  private applyCubeToState(userId: string, c: Cube) {
    const p = this.state.players.get(userId);
    if (!p) return;
    p.top = c.top;
    p.bottom = c.bottom;
    p.north = c.north;
    p.south = c.south;
    p.east = c.east;
    p.west = c.west;
  }

  private playerAt(r: number, c: number): string | null {
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (p && !p.finished && p.r === r && p.c === c) return uid;
    }
    return null;
  }

  private topColorAt(r: number, c: number, exceptUserId?: string): CubeColor | null {
    for (const uid of this.playerOrderSeats) {
      if (uid === exceptUserId) continue;
      const p = this.state.players.get(uid);
      if (p && !p.finished && p.r === r && p.c === c) return p.top as CubeColor;
    }
    return null;
  }

  private toPlayerSnapshot(p: UnknownPlayerState): PlayerSnapshot {
    return {
      userId: p.userId,
      r: p.r,
      c: p.c,
      top: p.top as CubeColor,
      finished: p.finished,
      turnOrder: p.turnOrder,
    };
  }

  private snapshotPlayers(): Map<string, PlayerSnapshot> {
    const m = new Map<string, PlayerSnapshot>();
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (p) m.set(uid, this.toPlayerSnapshot(p));
    }
    return m;
  }

  private applyPushLike(targetUserId: string, dir: Direction): boolean {
    const p = this.state.players.get(targetUserId);
    if (!p) return false;
    const { dr, dc } = stepOf(dir);
    const nr = p.r + dr;
    const nc = p.c + dc;
    if (!inBounds(this.state.boardSize, nr, nc)) return false;
    if (this.playerAt(nr, nc)) return false;
    p.r = nr;
    p.c = nc;
    const cur = this.cubes.get(targetUserId)!;
    const rolled = rollCube(cur, dir);
    this.cubes.set(targetUserId, rolled);
    this.applyCubeToState(targetUserId, rolled);
    // 밀어낸 효과에 의한 이동은 "밀기 연쇄 제한" 적용 — 추가 효과 없음. 추방은 예외(자동 결정).
    this.checkExileAuto(targetUserId);
    return true;
  }

  private ruleEnabled(ruleNumber: number): boolean {
    return this.state.enabledRules.includes(ruleNumber);
  }

  // ------------------------------------------------------------
  // 봇 AI
  // ------------------------------------------------------------

  /** 턴이 봇이고 pending choice 없으면 잠깐 뒤 move 실행. */
  private scheduleBotTurnIfBot(userId: string) {
    if (!isBotUserId(userId)) return;
    this.clock.setTimeout(() => this.botAct(userId), botThinkDelay());
  }

  private botAct(userId: string) {
    if (this.state.phase !== "playing") return;
    if (this.state.currentPlayerId !== userId) return;
    if (this.state.pendingChoice !== "none") return;
    const p = this.state.players.get(userId);
    if (!p || p.finished) return;
    const dir = this.botPickDirection(p.r, p.c, userId);
    if (!dir) {
      // 유효한 방향 없음 → 그냥 패스 (턴 타임아웃 대기)
      return;
    }
    this.executeTurnMove(userId, dir);
    // 추가 이동 대기 상태인 경우(룰 8) 재귀로 한번 더 시도
    if (
      this.state.phase === "playing" &&
      this.state.currentPlayerId === userId &&
      this.state.pendingChoice === "none" &&
      this.state.movesThisTurn < this.state.maxMovesPerTurn
    ) {
      this.clock.setTimeout(() => this.botAct(userId), botThinkDelay(500, 1000));
    }
  }

  /**
   * 봇 방향 선택 — 고수 수준 heuristic.
   *
   * 각 방향에 대해 점수 계산:
   *   +10 * (체비셰프 거리 감소량)
   *   -100 이동 후 본인이 흰색 추방 당할 위험 (exileCount 가 임계값-1 이상이면 치명적)
   *     exileCount 임계값 미만이면 -30 (경고 수준)
   *   +15 상대를 흰색 칸으로 밀어넣을 수 있음 (룰 3 응용 공격)
   *   +5  추방당하는 상대가 임계값에 가까워 페널티 유도
   *   +8  이동 후 3-in-a-row 가 만들어져 룰 8 추가 이동 유발
   *   -50 이동 불가 (벽/연쇄 밀기)
   *
   * 최고 점수 방향 중 ties 는 랜덤.
   */
  private botPickDirection(r: number, c: number, userId: string): Direction | null {
    const goalR = this.state.goalR;
    const goalC = this.state.goalC;
    const size = this.state.boardSize;
    const me = this.state.players.get(userId);
    if (!me) return null;
    const myCube = this.cubes.get(userId);
    if (!myCube) return null;
    const curDist = Math.max(Math.abs(r - goalR), Math.abs(c - goalC));
    const rule1 = this.ruleEnabled(1);
    const rule8 = this.ruleEnabled(8);
    const threshold = this.state.exileThreshold;
    const myExileCount = me.exileCount;
    const nearPenalty = rule1 && myExileCount >= threshold - 1; // 한 번 더 추방당하면 페널티

    const all: Direction[] = ["up", "down", "left", "right"];
    const scored = all.map((d) => {
      const { dr, dc } = stepOf(d);
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) return { d, score: -1000 };

      let score = 0;
      // (1) 거리 — 골인으로 가까워지는 양
      const newDist = Math.max(Math.abs(nr - goalR), Math.abs(nc - goalC));
      score += (curDist - newDist) * 10;

      // (2) 점유자 처리 — push 가능성
      const occupant = this.playerAt(nr, nc);
      if (occupant) {
        const pr = nr + dr;
        const pc = nc + dc;
        if (pr < 0 || pr >= size || pc < 0 || pc >= size) return { d, score: -1000 };
        if (this.playerAt(pr, pc)) return { d, score: -1000 };
        // push 결과로 상대가 흰색 칸으로 밀려나면 득점
        const targetCell = this.cells[pr]?.[pc];
        const pushedCube = this.cubes.get(occupant);
        if (pushedCube) {
          const rolledPushed = rollCube(pushedCube, d);
          const pushedBecomesWhiteTop = rolledPushed.top === "white";
          if (rule1 && (targetCell === "white" || pushedBecomesWhiteTop)) {
            score += 15;
            const pushedP = this.state.players.get(occupant);
            if (pushedP && pushedP.exileCount >= threshold - 1) score += 5;
          }
        }
      }

      // (3) 본인 이동 후 큐브 top / 셀 색 → 흰색 추방 위험
      const rolledSelf = rollCube(myCube, d);
      const willBeOnWhite = this.cells[nr]?.[nc] === "white";
      const willHaveWhiteTop = rolledSelf.top === "white";
      if (rule1 && (willBeOnWhite || willHaveWhiteTop)) {
        // 골에 도달하는 수면 추방이 건너뛰어짐 (goal 체크가 먼저)
        const isGoalMove = nr === goalR && nc === goalC;
        if (!isGoalMove) {
          score += nearPenalty ? -100 : -30;
        }
      }

      // (4) 룰 8 — 3-in-a-row 로 추가 이동 유발
      if (rule8) {
        const colorAtCb = (rr: number, cc: number) => this.topColorAt(rr, cc, userId);
        const willLine = hasThreeInLine(
          this.cells,
          { r: nr, c: nc },
          rolledSelf.top as CubeColor,
          "white",
          colorAtCb,
        );
        if (willLine) score += 8;
      }

      // (5) 골인! 최우선.
      if (nr === goalR && nc === goalC) score += 1000;

      return { d, score };
    });

    scored.sort((a, b) => b.score - a.score);
    if (scored[0].score <= -1000) return null;
    // 상위 tie 랜덤
    const top = scored[0].score;
    const tops = scored.filter((s) => s.score === top);
    return tops[Math.floor(Math.random() * tops.length)].d;
  }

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

  private allSeatsConnected(): boolean {
    for (const uid of this.playerOrderSeats) {
      const p = this.state.players.get(uid);
      if (!p?.connected) return false;
    }
    return true;
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }

  private parseDirection(raw: unknown): Direction | null {
    if (!raw || typeof raw !== "object") return null;
    const d = (raw as { direction?: unknown }).direction;
    if (d === "up" || d === "down" || d === "left" || d === "right") return d;
    return null;
  }

  private async logMove(
    userId: string,
    kind: string,
    direction: Direction | null,
    payload: Record<string, unknown>,
  ) {
    try {
      await getServiceClient().from("unknown_moves").insert({
        session_id: this.state.sessionId,
        round: this.state.currentRound,
        turn_seq: this.state.movesThisTurn,
        user_id: userId,
        move_kind: kind,
        direction,
        payload,
      });
    } catch (e) {
      console.error(`[unknown:${this.roomId}] logMove:`, e);
    }
  }
}

// 사용하지 않는 타입 import 를 TS 가 제거하지 않도록 재export.
export type { CellColor };
