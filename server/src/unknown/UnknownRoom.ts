import { Client, Delayed, Room } from "colyseus";
import { UnknownPlayerState, UnknownState } from "./schema/UnknownState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import {
  initialCube,
  rollCube,
  type Cube,
  type CubeColor,
  type Direction,
} from "./rules/cube";
import {
  boardSizeForPlayers,
  countColorIn3x3,
  generateBoard,
  hasThreeInLine,
  inBounds,
  perimeterCells,
  stepOf,
  uniqueColorsIn3x3,
  type BoardGrid,
  type CellColor,
} from "./rules/board";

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
      const dir = this.parseDirection(raw);
      if (!dir) return;
      this.executeTurnMove(userId, dir);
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
        // 히든 룰 1 (흰색 추방) 은 밀려난 말에도 적용 (룰 3 예외)
        this.checkExileIfEnabled(occupant);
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

    // 흰색 추방 체크 (룰 1)
    this.checkExileIfEnabled(userId);
    if (p.finished) return; // 추방 중 종료되지는 않음, 안전 가드

    // 룰 4/5 (색 변경) — 선택 UI는 P1 자동 결정
    if (this.ruleEnabled(4)) {
      const same = countColorIn3x3(
        this.cells,
        { r: p.r, c: p.c },
        p.top as CubeColor,
        "white",
        (rr, cc) => this.topColorAt(rr, cc, userId),
      );
      if (same === 0) {
        const candidates = uniqueColorsIn3x3(
          this.cells,
          { r: p.r, c: p.c },
          "white",
          (rr, cc) => this.topColorAt(rr, cc, userId),
        ).filter((c) => c !== (p.top as CubeColor));
        if (candidates.length > 0) {
          const next = candidates[0];
          // top 색만 변경 (큐브 전체 orientation 은 유지하지 않음 — 요구사항 기본: top만 바꿈)
          const cur = this.cubes.get(userId)!;
          const changed: Cube = { ...cur, top: next };
          this.cubes.set(userId, changed);
          this.applyCubeToState(userId, changed);
          this.logMove(userId, "color_change", null, { to: next });
          this.broadcast("color_changed", { userId, to: next });
        }
      }
    }

    // 룰 6/7 (다른 말 이동) — P1 자동 결정
    if (this.ruleEnabled(6)) {
      const curTop = (this.state.players.get(userId)?.top ?? "white") as CubeColor;
      const sameCount = countColorIn3x3(
        this.cells,
        { r: p.r, c: p.c },
        curTop,
        "white",
        (rr, cc) => this.topColorAt(rr, cc, userId),
      );
      if (sameCount >= 3) {
        // 룰 7 (노란색 특별 이동): 색 무관
        let targets: string[] = [];
        if (curTop === "yellow" && this.ruleEnabled(7)) {
          targets = this.playerOrderSeats.filter((u) => u !== userId && !this.state.players.get(u)?.finished);
        } else {
          targets = this.playerOrderSeats.filter((u) => {
            if (u === userId) return false;
            const pp = this.state.players.get(u);
            if (!pp || pp.finished) return false;
            return (pp.top as CubeColor) === curTop;
          });
        }
        if (targets.length > 0) {
          const tid = targets[0];
          // 자동 결정: 대상 플레이어를 "골 방향" 으로 1칸 밀기 (가장 짧은 거리 축)
          const tp = this.state.players.get(tid)!;
          const dir = this.pickDirectionToward(tp, { r: this.state.goalR, c: this.state.goalC });
          if (dir) {
            const applied = this.applyPushLike(tid, dir);
            if (applied) {
              this.logMove(userId, "move_other", dir, { target: tid });
              this.broadcast("moved_other", { byUserId: userId, targetUserId: tid, dir });
            }
          }
        }
      }
    }

    // 룰 8 (추가 이동): 일직선 3목
    if (this.ruleEnabled(8)) {
      const curTop = (this.state.players.get(userId)?.top ?? "white") as CubeColor;
      const line = hasThreeInLine(
        this.cells,
        { r: p.r, c: p.c },
        curTop,
        "white",
        (rr, cc) => this.topColorAt(rr, cc, userId),
      );
      if (line) {
        this.broadcast("extra_move", { userId });
        // 추가 이동: 턴 유지. 플레이어가 다음 move 를 보낼 수 있음.
        // 턴 타이머 연장 (간단히 reset)
        const deadline = Date.now() + this.state.turnSeconds * 1000;
        this.state.turnDeadline = deadline;
        this.schedulePhaseTimeout(deadline, () => {
          if (this.state.phase !== "playing" || this.state.currentPlayerId !== userId) return;
          this.endTurn();
        });
        return; // 턴 종료 안 함
      }
    }

    // 모든 효과 처리 완료 → 턴 종료
    this.endTurn();
  }

  private checkExileIfEnabled(userId: string) {
    if (!this.ruleEnabled(1)) return;
    const p = this.state.players.get(userId);
    if (!p || p.finished) return;
    // 조건 A: top 색 흰색
    const whiteByTop = (p.top as CubeColor) === "white";
    // 조건 B: 도착 셀 흰색 (cells[r][c] === 'white')
    const cell = this.cells[p.r][p.c];
    const whiteByCell = cell === "white";
    if (!whiteByTop && !whiteByCell) return;

    // 추방: 외곽 빈 셀 중 자동으로 "본인이 선택한다" — 자동 결정: 가장 먼 빈 셀
    const perim = perimeterCells(this.state.boardSize).filter(
      (pp) => !(pp.r === this.state.goalR && pp.c === this.state.goalC),
    );
    const free = perim.filter((pp) => !this.playerAt(pp.r, pp.c));
    const dest = free.length > 0 ? this.farthestFrom(p.r, p.c, free) : perim[0];
    p.r = dest.r;
    p.c = dest.c;
    p.exileCount += 1;
    this.logMove(userId, "exile", null, { to: dest, exileCount: p.exileCount });
    this.broadcast("exiled", { userId, to: dest });

    // 추방 표식 3개 이상 + 아직 penalty 미적용 → 2명까지 페널티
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
    const scale = 1 + 0.1 * Math.max(0, n - 2);
    const baseByRank = (r: number) => (r === 1 ? 100 : r === 2 ? 70 : r === 3 ? 50 : 30);

    const resultRows = rows.map((r) => {
      const rank = rankByUser.get(r.userId) ?? n;
      const raw = Math.round(baseByRank(rank) * scale);
      const penalty = r.penaltyApplied ? this.rules.penalty_points : 0;
      const pts = Math.max(0, raw - penalty);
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

  private farthestFrom(
    fromR: number,
    fromC: number,
    cells: Array<{ r: number; c: number }>,
  ): { r: number; c: number } {
    let best = cells[0];
    let bestD = -1;
    for (const c of cells) {
      const d = Math.abs(c.r - fromR) + Math.abs(c.c - fromC);
      if (d > bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  private pickDirectionToward(
    from: { r: number; c: number },
    to: { r: number; c: number },
  ): Direction | null {
    const dr = to.r - from.r;
    const dc = to.c - from.c;
    if (Math.abs(dr) >= Math.abs(dc)) {
      if (dr > 0) return "down";
      if (dr < 0) return "up";
    }
    if (dc > 0) return "right";
    if (dc < 0) return "left";
    return null;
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
    // 밀어낸 효과에 의한 이동은 "밀기 연쇄 제한" 적용 — 추가 효과 없음. 추방은 예외.
    this.checkExileIfEnabled(targetUserId);
    return true;
  }

  private ruleEnabled(ruleNumber: number): boolean {
    return this.state.enabledRules.includes(ruleNumber);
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
