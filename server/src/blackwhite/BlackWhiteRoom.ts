import { Client, Delayed, Room } from "colyseus";
import {
  BlackWhitePlayerState,
  BlackWhiteState,
} from "./schema/BlackWhiteState";
import { getServiceClient } from "../lib/supabase";
import { maybeAutoResolveRound } from "../lib/tournament/autoResolve";
import { FORFEIT_PENALTY_POINTS, isPracticeSession, pointsForRank } from "../lib/tournament/scoring";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";
import { botThinkDelay, isBotUserId, loadBotProfiles } from "../lib/bot";
import { ALL_TILES, colorOf, TILES_PER_PLAYER, type Tile } from "./rules/tiles";
import {
  finalWinner,
  isGameOver,
  judge,
  nextLeader,
  type RoundResult,
} from "./rules/judge";
import { pickRandomRemaining, validateSubmit } from "./rules/validate";

type CreateOptions = { gameId: string };
type JoinOptions = { token: string };

const TOTAL_ROUNDS = 9;
const TURN_SECONDS = 30;
const RESOLVED_FLASH_MS = 1500;

type Side = "a" | "b";

/**
 * 흑과 백 룸(blackwhite_v1).
 * 2인 전용. 서버가 숫자/판정/타이머 전부 관리. state에는 색/결과만.
 *
 * 흐름:
 *   waiting (2인 접속) → playing (9라운드) → ended
 *   각 라운드: leader_submit → follower_submit → resolved(1.5초) → 다음
 */
export class BlackWhiteRoom extends Room<BlackWhiteState> {
  state = new BlackWhiteState();
  maxClients = 2;
  autoDispose = true;

  private playerOrder: string[] = []; // [aUserId, bUserId]
  /** 서버 메모리 전용: 각 플레이어가 라운드별로 실제로 낸 숫자. state에 올리지 않음. */
  private privatePlays: Record<Side, (Tile | null)[]> = { a: [], b: [] };
  /** 각 플레이어가 지금까지 사용한 타일 집합. */
  private usedTiles: Record<Side, Set<Tile>> = { a: new Set(), b: new Set() };
  /** 이번 라운드에 제출된 숫자(resolve 전까지 서버만 보유). */
  private currentPending: Record<Side, Tile | null> = { a: null, b: null };

  private turnTimer?: Delayed;
  private resolvedTimer?: Delayed;
  private started = false;
  private finalized = false;
  private historyLog: Array<{
    round: number;
    leader: Side;
    aTile: Tile | null;
    bTile: Tile | null;
    result: RoundResult | null;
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
    if (session.game_type !== "blackwhite_v1") {
      throw new Error(`unexpected game_type: ${session.game_type}`);
    }

    this.playerOrder = (session.player_order ?? []) as string[];
    if (this.playerOrder.length !== 2) {
      throw new Error(`blackwhite requires exactly 2 players, got ${this.playerOrder.length}`);
    }

    // 1라운드 선 랜덤
    const leaderIdx = Math.random() < 0.5 ? 0 : 1;
    const firstLeader: Side = leaderIdx === 0 ? "a" : "b";

    this.state.sessionId = session.id;
    this.state.roomId = session.room_id;
    this.state.phase = "waiting";
    this.state.totalRounds = TOTAL_ROUNDS;
    this.state.turnSeconds = TURN_SECONDS;
    this.state.leaderSide = firstLeader;
    this.state.roundPhase = "leader_submit";
    for (const uid of this.playerOrder) this.state.playerOrder.push(uid);

    this.setMetadata({ gameId: session.id, roomId: session.room_id });

    const { error: bgErr } = await sb.from("blackwhite_games").insert({
      session_id: session.id,
      first_leader_side: firstLeader,
    });
    if (bgErr) {
      if (bgErr.code === "23505") {
        console.warn(
          `[blackwhite:${this.roomId}] duplicate session_id=${session.id}, discarding this room`,
        );
        throw new Error(`duplicate_room_for_session_${session.id}`);
      }
      console.error(`[blackwhite:${this.roomId}] blackwhite_games insert failed:`, bgErr.message);
    }

    this.onMessage("ping", (c) => c.send("pong", { ts: Date.now() }));
    this.onMessage("submit", (c, p) => this.handleSubmit(c, p));
    this.onMessage("rematch", (c, _p) => this.handleRematch(c));

    this.onMessage("forfeit", (client) => {
      const userId = this.userIdOf(client);
      if (!userId) return;
      const p = this.state.players.get(userId);
      if (!p || p.forfeited) return;
      p.forfeited = true;
      p.connected = false;
      console.log(
        `[blackwhite:${this.roomId}] forfeit ${p.nickname}(${userId.slice(0, 8)})`,
      );
      // 1-on-1: 즉시 상대 승으로 종료
      if (this.state.phase !== "ended") {
        void this.endGame("forfeit", userId);
      }
    });

    // 봇 자동 참가 (player_order 중 is_bot 유저)
    await this.autoJoinBots();

    console.log(
      `[blackwhite:${this.roomId}] created session=${session.id} first_leader=${firstLeader}`,
    );
  }

  /**
   * player_order 에 있는 봇 user_id 들을 state.players 에 등록.
   * 봇은 Colyseus client 없이 서버 자체적으로 "접속 완료" 상태로 둠.
   * 사람 참가자가 WebSocket 접속하면 total=2 가 되어 게임 시작.
   */
  private async autoJoinBots() {
    const botIds = this.playerOrder.filter((uid) => isBotUserId(uid));
    if (botIds.length === 0) return;
    const profiles = await loadBotProfiles(botIds);
    for (const botId of botIds) {
      const idx = this.playerOrder.indexOf(botId);
      const profile = profiles.find((pr) => pr.id === botId);
      const side: Side = idx === 0 ? "a" : "b";
      const p = new BlackWhitePlayerState();
      p.userId = botId;
      p.nickname = profile?.username ?? `AI #${idx + 1}`;
      p.avatarUrl = profile?.avatar_url ?? "🤖";
      p.side = side;
      p.connected = true;
      this.state.players.set(botId, p);
      console.log(
        `[blackwhite:${this.roomId}] bot joined ${p.nickname} side=${side}`,
      );
    }
    // 봇만 있고 사람이 아직 안 들어온 경우, 사람 onJoin 이 size=2 트리거.
    if (!this.started && this.state.players.size === 2) {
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

    const side: Side = idx === 0 ? "a" : "b";
    const p = new BlackWhitePlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.side = side;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[blackwhite:${this.roomId}] join ${p.nickname} side=${side} total=${this.state.players.size}/2`,
    );

    if (!this.started && this.state.players.size === 2) {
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
      `[blackwhite:${this.roomId}] leave ${p.nickname}(${userId.slice(0, 8)}) consented=${consented}`,
    );
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
    } catch {
      console.log(`[blackwhite:${this.roomId}] reconnection timeout ${p.nickname} → forfeit`);
      if (this.state.phase === "playing") {
        void this.endGame("forfeit", userId);
      }
    }
  }

  onDispose() {
    this.clearTurnTimer();
    this.clearResolvedTimer();
    console.log(`[blackwhite:${this.roomId}] disposed session=${this.state.sessionId}`);

    if (!this.finalized && this.state.sessionId) {
      const sb = getServiceClient();
      const now = new Date().toISOString();
      void sb
        .from("game_sessions")
        .update({ ended_at: now })
        .eq("id", this.state.sessionId)
        .is("ended_at", null)
        .then(({ error }) => {
          if (error) console.error(`[blackwhite:${this.roomId}] abandon session:`, error.message);
        });
      void sb
        .from("rooms")
        .update({ status: "abandoned", finished_at: now })
        .eq("id", this.state.roomId)
        .eq("status", "in_game")
        .then(({ error }) => {
          if (error) console.error(`[blackwhite:${this.roomId}] abandon room:`, error.message);
        });
    }
  }

  // ------------------------------------------------------------
  // 흐름
  // ------------------------------------------------------------

  private startRound(round: number) {
    this.clearTurnTimer();
    this.clearResolvedTimer();

    if (round > this.state.totalRounds) {
      void this.endGame("complete", null);
      return;
    }

    this.state.phase = "playing";
    this.state.currentRound = round;
    this.state.roundPhase = "leader_submit";
    this.state.leaderColor = "";
    this.state.followerColor = "";
    this.currentPending = { a: null, b: null };

    // 매 라운드 submittedThisRound 리셋
    this.state.players.forEach((p) => {
      p.submittedThisRound = false;
    });

    this.armTurnTimer();
    this.broadcast("round_started", {
      round,
      leaderSide: this.state.leaderSide,
      deadline: this.state.turnDeadline,
    });
    console.log(`[blackwhite:${this.roomId}] round ${round} leader=${this.state.leaderSide}`);
    this.scheduleBotIfTurn();
  }

  private armTurnTimer() {
    this.clearTurnTimer();
    const now = Date.now();
    this.state.turnStartedAt = now;
    this.state.turnDeadline = now + TURN_SECONDS * 1000;
    this.turnTimer = this.clock.setTimeout(() => {
      this.handleTurnTimeout();
    }, TURN_SECONDS * 1000);
  }

  private clearTurnTimer() {
    this.turnTimer?.clear();
    this.turnTimer = undefined;
  }

  private clearResolvedTimer() {
    this.resolvedTimer?.clear();
    this.resolvedTimer = undefined;
  }

  /** 턴 타임아웃: 아직 제출 안 한 쪽이 랜덤 자동 제출. */
  private handleTurnTimeout() {
    if (this.state.phase !== "playing") return;

    const pending: Side[] = [];
    if (this.state.roundPhase === "leader_submit") {
      pending.push(this.state.leaderSide as Side);
    } else if (this.state.roundPhase === "follower_submit") {
      pending.push(this.otherSide(this.state.leaderSide as Side));
    } else return;

    for (const side of pending) {
      if (this.currentPending[side] !== null) continue;
      const used = [...this.usedTiles[side]];
      const pick = pickRandomRemaining(used);
      if (pick === null) continue;
      this.applyPending(side, pick, true);
    }
  }

  /** 서버 내부: side가 낸 타일을 반영. 자동/수동 공통. */
  private applyPending(side: Side, tile: Tile, auto: boolean) {
    this.currentPending[side] = tile;
    this.usedTiles[side].add(tile);
    const userId = this.playerOrder[side === "a" ? 0 : 1];
    const player = this.state.players.get(userId);
    if (player) {
      player.usedCount += 1;
      if (colorOf(tile) === "black") player.blackLeft -= 1;
      else player.whiteLeft -= 1;
      player.submittedThisRound = true;
    }

    if (side === this.state.leaderSide) {
      this.state.leaderColor = colorOf(tile);
      this.state.roundPhase = "follower_submit";
      this.broadcast("leader_submitted", {
        round: this.state.currentRound,
        color: this.state.leaderColor,
        auto,
      });
      // 후 입장에선 새 턴 타이머가 다시 돌아간다(총 30초로 리셋).
      this.armTurnTimer();
      this.scheduleBotIfTurn();
    } else {
      this.state.followerColor = colorOf(tile);
      this.resolveRound();
    }
  }

  /** 봇 턴이면 사고 시간 후 자동 제출 스케줄. */
  private scheduleBotIfTurn() {
    if (this.state.phase !== "playing") return;
    const expectingLeader = this.state.roundPhase === "leader_submit";
    const expectingFollower = this.state.roundPhase === "follower_submit";
    if (!expectingLeader && !expectingFollower) return;
    const expectedSide: Side = expectingLeader
      ? (this.state.leaderSide as Side)
      : this.otherSide(this.state.leaderSide as Side);
    const userId = this.playerOrder[expectedSide === "a" ? 0 : 1];
    if (!isBotUserId(userId)) return;
    if (this.currentPending[expectedSide] !== null) return;

    this.clock.setTimeout(() => this.botSubmit(expectedSide), botThinkDelay());
  }

  /**
   * 봇 heuristic (흑과 백) — 고수 수준.
   *
   * 공개 정보:
   *   - 상대/나의 남은 흑·백 타일 수 (player.blackLeft/whiteLeft)
   *   - 현재 점수, 남은 라운드 수
   *   - 선(leader) 색 (후 차례일 때)
   *
   * 선(leader) 전략:
   *   1) 큰 점수 우위 → 리스크 최소: 흑(짝수) 중 가장 큰 타일
   *   2) 점수 뒤짐 → 공격: 상대 흑이 부족하면 큰 흑, 상대 백이 부족하면 큰 백.
   *      그 외엔 큰 흑 (흑이 수량 많음)
   *   3) 균형 → 중간값 (3~5) 선호
   *
   * 후(follower) 전략:
   *   - 선 색이 알려짐. 상대의 그 색 타일 남은 수를 보고 상대가 낸 숫자를 추정.
   *     상대의 해당 색 남은 수 <= 2 → 상대가 큰 수 (6+) 를 냈을 확률 高.
   *     그 외 → 중간값 (3~5).
   *   - 상대 색 추정치를 이길 수 있으면 → 같은 색 큰 수.
   *   - 이길 수 없으면 → 다른 색 가장 작은 수 (버리기).
   */
  private botSubmit(side: Side) {
    if (this.state.phase !== "playing") return;
    if (this.currentPending[side] !== null) return;
    const used = this.usedTiles[side];
    const remaining = ALL_TILES.filter((t) => !used.has(t));
    if (remaining.length === 0) return;

    const myUid = this.playerOrder[side === "a" ? 0 : 1];
    const oppUid = this.playerOrder[side === "a" ? 1 : 0];
    const me = this.state.players.get(myUid);
    const opp = this.state.players.get(oppUid);
    const myScore = me?.score ?? 0;
    const oppScore = opp?.score ?? 0;
    const oppBlackLeft = opp?.blackLeft ?? 0;
    const oppWhiteLeft = opp?.whiteLeft ?? 0;
    const remainingRounds = Math.max(0, this.state.totalRounds - this.state.currentRound + 1);
    const lead = myScore - oppScore;

    const isLeader = side === this.state.leaderSide;
    let pick: Tile;

    if (isLeader) {
      pick = this.pickLeaderTile(remaining, lead, remainingRounds, oppBlackLeft, oppWhiteLeft);
    } else {
      const leaderColor = this.state.leaderColor as "black" | "white" | "";
      pick = this.pickFollowerTile(
        remaining,
        leaderColor,
        oppBlackLeft,
        oppWhiteLeft,
        lead,
      );
    }
    this.applyPending(side, pick, true);
  }

  /** 선(leader) 타일 선택 — 점수 상황 + 상대 색 재고 기반. */
  private pickLeaderTile(
    remaining: Tile[],
    lead: number,
    remainingRounds: number,
    oppBlackLeft: number,
    oppWhiteLeft: number,
  ): Tile {
    const blacks = remaining.filter((t) => colorOf(t) === "black");
    const whites = remaining.filter((t) => colorOf(t) === "white");

    // (1) 압도적 우위 → 안정적으로 흑(짝수) 중 큰 수. 지더라도 1점 차이라 안전.
    //     남은 라운드 수보다 큰 점수 리드라면 "비겨도 이김".
    if (lead > remainingRounds && blacks.length > 0) {
      blacks.sort((a, b) => b - a);
      return blacks[0];
    }

    // (2) 뒤지는 경우 — 공격적으로 상대 "약점 색" 큰 수.
    if (lead < 0) {
      // 상대 흑이 적다면 흑 큰 수 승률↑
      if (oppBlackLeft <= 1 && blacks.length > 0) {
        blacks.sort((a, b) => b - a);
        return blacks[0];
      }
      // 상대 백이 적다면 백 큰 수
      if (oppWhiteLeft <= 1 && whites.length > 0) {
        whites.sort((a, b) => b - a);
        return whites[0];
      }
      // 일반 뒤짐 → 큰 흑(이길 확률 높음)
      if (blacks.length > 0) {
        blacks.sort((a, b) => b - a);
        return blacks[0];
      }
      if (whites.length > 0) {
        whites.sort((a, b) => b - a);
        return whites[0];
      }
    }

    // (3) 균형 — 중앙값 선호. 상대 재고가 균형이면 4 근처를 내서 정보 노출 최소화.
    const sorted = [...remaining].sort((a, b) => {
      const da = Math.abs(a - 4);
      const db = Math.abs(b - 4);
      if (da !== db) return da - db;
      // 동률이면 흑 우선 (수량이 많아 다음 라운드에도 선택지 多)
      return (colorOf(a) === "black" ? 0 : 1) - (colorOf(b) === "black" ? 0 : 1);
    });
    return sorted[0];
  }

  /** 후(follower) 타일 선택 — 선 색 + 상대 재고 기반 추정. */
  private pickFollowerTile(
    remaining: Tile[],
    leaderColor: "black" | "white" | "",
    oppBlackLeft: number,
    oppWhiteLeft: number,
    lead: number,
  ): Tile {
    if (leaderColor === "") {
      // 색 미확정 — 안전 폴백 (중간값)
      const sorted = [...remaining].sort((a, b) => Math.abs(a - 4) - Math.abs(b - 4));
      return sorted[0];
    }

    // 상대가 낸 색의 그의 남은 재고 (지금 그 색 1개 더 소비됨 — public 에선 이미 감소 반영)
    const oppLeftOfColor = leaderColor === "black" ? oppBlackLeft : oppWhiteLeft;
    // 재고 적음 → 상대는 큰 수를 썼을 가능성 ↑ (아껴둔 "에이스")
    //   black: {0,2,4,6,8} 최고=8. white: {1,3,5,7} 최고=7.
    //   oppLeftOfColor <= 1 → 6/7/8 중 하나를 썼다고 보수 추정.
    //   <= 2 → 중~상단 (4/5 이상).
    //   그 외 → 중앙값 (2~4).
    const guessedOpponent: number =
      oppLeftOfColor <= 1
        ? leaderColor === "black" ? 8 : 7
        : oppLeftOfColor <= 2
          ? leaderColor === "black" ? 6 : 5
          : leaderColor === "black" ? 4 : 3;

    const sameColor = remaining.filter((t) => colorOf(t) === leaderColor);
    const otherColor = remaining.filter((t) => colorOf(t) !== leaderColor);

    // 같은 색 중 guess 초과하는 수 → 가장 작은 걸 쓰면 자원 아낌 (이기되 최소 소비)
    const winners = sameColor.filter((t) => t > guessedOpponent);
    if (winners.length > 0) {
      winners.sort((a, b) => a - b);
      return winners[0];
    }

    // guess 를 못 이길 것 같음 → "버릴" 선택.
    //   다른 색 중 가장 작은 수. (다음 라운드를 위해 큰 수 보존)
    if (otherColor.length > 0) {
      otherColor.sort((a, b) => a - b);
      // 단, 점수가 크게 뒤진 경우엔 포기할 수 없으므로 같은 색 최대 수로 베팅 (bluff)
      if (lead < -1 && sameColor.length > 0) {
        sameColor.sort((a, b) => b - a);
        return sameColor[0];
      }
      return otherColor[0];
    }

    // 같은 색만 남음 — 작은 수로 최소 손실
    sameColor.sort((a, b) => a - b);
    return sameColor[0];
  }

  private resolveRound() {
    this.clearTurnTimer();
    const aTile = this.currentPending.a;
    const bTile = this.currentPending.b;
    if (aTile === null || bTile === null) {
      // 안전장치: 양쪽 다 있어야 함
      return;
    }
    const result = judge(aTile, bTile);
    this.state.lastResult = result;
    this.state.lastRound = this.state.currentRound;

    // 점수 반영
    const aPlayer = this.state.players.get(this.playerOrder[0]);
    const bPlayer = this.state.players.get(this.playerOrder[1]);
    if (result === "a_win" && aPlayer) aPlayer.score += 1;
    if (result === "b_win" && bPlayer) bPlayer.score += 1;

    // history 기록(서버 전용)
    this.privatePlays.a.push(aTile);
    this.privatePlays.b.push(bTile);
    this.historyLog.push({
      round: this.state.currentRound,
      leader: this.state.leaderSide as Side,
      aTile,
      bTile,
      result,
    });

    this.state.roundPhase = "resolved";
    this.broadcast("round_resolved", {
      round: this.state.currentRound,
      result,
      aColor: colorOf(aTile),
      bColor: colorOf(bTile),
      aScore: aPlayer?.score ?? 0,
      bScore: bPlayer?.score ?? 0,
      // ⚠ aTile/bTile 숫자는 종료 시까지 전송하지 않는다.
    });

    // 다음 선 결정
    this.state.leaderSide = nextLeader(this.state.leaderSide as Side, result);

    // 종료 체크
    const aScore = aPlayer?.score ?? 0;
    const bScore = bPlayer?.score ?? 0;
    const completedRounds = this.state.currentRound;
    const gameOver = isGameOver(aScore, bScore, completedRounds, this.state.totalRounds);
    const nextRound = completedRounds + 1;
    this.resolvedTimer = this.clock.setTimeout(() => {
      if (gameOver) {
        void this.endGame(
          completedRounds >= this.state.totalRounds ? "complete" : "early",
          null,
        );
      } else {
        this.startRound(nextRound);
      }
    }, RESOLVED_FLASH_MS);
  }

  // ------------------------------------------------------------
  // 메시지
  // ------------------------------------------------------------

  private handleSubmit(client: Client, payload: unknown) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "playing") {
      client.send("submit_rejected", { reason: "지금은 제출할 수 없습니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player) return;
    const side = player.side as Side;

    // 자기 차례인지 확인
    const expectingLeader = this.state.roundPhase === "leader_submit";
    const expectingFollower = this.state.roundPhase === "follower_submit";
    if (expectingLeader && side !== this.state.leaderSide) {
      client.send("submit_rejected", { reason: "선 플레이어의 제출을 기다리는 중입니다." });
      return;
    }
    if (expectingFollower && side === this.state.leaderSide) {
      client.send("submit_rejected", { reason: "상대의 제출을 기다리는 중입니다." });
      return;
    }
    if (!expectingLeader && !expectingFollower) {
      client.send("submit_rejected", { reason: "지금은 제출 단계가 아닙니다." });
      return;
    }
    if (this.currentPending[side] !== null) {
      client.send("submit_rejected", { reason: "이미 이번 라운드에 제출했습니다." });
      return;
    }

    const tileIn = parseSubmitTile(payload);
    const used = [...this.usedTiles[side]];
    const v = validateSubmit(tileIn, used);
    if (!v.ok) {
      client.send("submit_rejected", { reason: this.friendlyError(v.error) });
      return;
    }

    this.applyPending(side, v.tile, false);
  }

  private handleRematch(client: Client) {
    const userId = this.userIdOf(client);
    if (!userId) return;
    if (this.state.phase !== "ended") {
      client.send("submit_rejected", { reason: "게임이 끝난 뒤 재대결 가능합니다." });
      return;
    }
    const player = this.state.players.get(userId);
    if (!player) return;
    if (player.rematchRequested) return;
    player.rematchRequested = true;
    this.broadcast("rematch_update", {
      byUserId: userId,
      allReady: [...this.state.players.values()].every((p) => p.rematchRequested),
    });
    // 실제 새 세션 생성은 클라이언트가 서버액션으로 처리.
    // 양쪽 rematchRequested가 true가 되면 클라가 UI를 "방장이 새 방 만들기"로 전환.
  }

  // ------------------------------------------------------------
  // 종료
  // ------------------------------------------------------------

  private async endGame(reason: "complete" | "early" | "forfeit", forfeitUserId: string | null) {
    if (this.finalized) return;
    this.finalized = true;
    this.clearTurnTimer();
    this.clearResolvedTimer();
    this.state.phase = "ended";
    this.state.endReason = reason;

    const aUser = this.playerOrder[0];
    const bUser = this.playerOrder[1];
    const a = this.state.players.get(aUser);
    const b = this.state.players.get(bUser);

    let winnerSide: Side | "draw";
    if (reason === "forfeit") {
      winnerSide = forfeitUserId === aUser ? "b" : "a";
    } else {
      winnerSide = finalWinner(a?.score ?? 0, b?.score ?? 0);
    }
    const winnerUserId =
      winnerSide === "draw" ? "" : winnerSide === "a" ? aUser : bUser;
    this.state.winnerId = winnerUserId;

    // ⚠ 종료 시점에 **한 번만** 숫자 기록 공개
    const history = this.historyLog.map((h) => ({
      round: h.round,
      leader: h.leader,
      aTile: h.aTile,
      bTile: h.bTile,
      result: h.result,
    }));

    let pointsAwarded: Array<{ userId: string; pointsAwarded: number }> = [];
    try {
      pointsAwarded = await this.persistEnd(winnerSide, winnerUserId, history);
    } catch (e) {
      console.error(`[blackwhite:${this.roomId}] persist failed:`, e);
    }

    // 대회 라운드 소속이면 자동 집계 트리거 (Phase T2). 일반 방이면 no-op.
    void maybeAutoResolveRound(this.state.sessionId).catch((e) =>
      console.error(`[blackwhite:${this.roomId}] auto-resolve failed:`, e),
    );

    this.broadcast("game_ended", {
      reason,
      winnerUserId: winnerUserId || null,
      aScore: a?.score ?? 0,
      bScore: b?.score ?? 0,
      history,
      pointsAwarded,
    });

    // autoDispose=true라 재대결용으로는 쓸 수 없지만, 디스커넥트 전 잠시 state ended 유지
    this.clock.setTimeout(() => this.disconnect(), 30_000);
  }

  private async persistEnd(
    winnerSide: Side | "draw",
    winnerUserId: string,
    history: Array<{
      round: number;
      leader: Side;
      aTile: Tile | null;
      bTile: Tile | null;
      result: RoundResult | null;
    }>,
  ): Promise<Array<{ userId: string; pointsAwarded: number }>> {
    const sb = getServiceClient();
    const now = new Date().toISOString();
    const aUser = this.playerOrder[0];
    const bUser = this.playerOrder[1];
    const a = this.state.players.get(aUser);
    const b = this.state.players.get(bUser);
    const aScore = a?.score ?? 0;
    const bScore = b?.score ?? 0;

    // 연습 세션(봇 포함) 여부 — 모든 포인트 0 + profiles 업데이트 skip.
    const isPractice = isPracticeSession(this.playerOrder);

    // 1:1 포인트 공식: 승 +100, 패 -50, 무승부(공동 1위) 0. (2계정 어뷰징 방지로 패자 마이너스)
    // 중도 포기자는 rank 와 무관하게 FORFEIT_PENALTY_POINTS.
    const aForfeited = a?.forfeited === true;
    const bForfeited = b?.forfeited === true;
    const resultRows: Array<{
      session_id: string;
      user_id: string;
      rank: number;
      points_awarded: number;
      final_score: number;
      payload: Record<string, unknown>;
    }> = [];
    if (winnerSide === "draw") {
      const drawPoints = pointsForRank(1, 2, { tiedAtFirst: true });
      resultRows.push(
        {
          session_id: this.state.sessionId,
          user_id: aUser,
          rank: 1,
          points_awarded: isPractice ? 0 : aForfeited ? FORFEIT_PENALTY_POINTS : drawPoints,
          final_score: aScore,
          payload: { side: "a", draw: true, forfeited: aForfeited },
        },
        {
          session_id: this.state.sessionId,
          user_id: bUser,
          rank: 1,
          points_awarded: isPractice ? 0 : bForfeited ? FORFEIT_PENALTY_POINTS : drawPoints,
          final_score: bScore,
          payload: { side: "b", draw: true, forfeited: bForfeited },
        },
      );
    } else {
      const loserUser = winnerUserId === aUser ? bUser : aUser;
      const winnerScore = winnerUserId === aUser ? aScore : bScore;
      const loserScore = winnerUserId === aUser ? bScore : aScore;
      const winnerForfeited = winnerUserId === aUser ? aForfeited : bForfeited;
      const loserForfeited = winnerUserId === aUser ? bForfeited : aForfeited;
      const winPoints = pointsForRank(1, 2);
      const losePoints = pointsForRank(2, 2);
      resultRows.push(
        {
          session_id: this.state.sessionId,
          user_id: winnerUserId,
          rank: 1,
          points_awarded: isPractice ? 0 : winnerForfeited ? FORFEIT_PENALTY_POINTS : winPoints,
          final_score: winnerScore,
          payload: { side: winnerSide, forfeited: winnerForfeited },
        },
        {
          session_id: this.state.sessionId,
          user_id: loserUser,
          rank: 2,
          points_awarded: isPractice ? 0 : loserForfeited ? FORFEIT_PENALTY_POINTS : losePoints,
          final_score: loserScore,
          payload: { side: winnerSide === "a" ? "b" : "a", forfeited: loserForfeited },
        },
      );
    }

    // 1) game_sessions
    {
      const { error } = await sb
        .from("game_sessions")
        .update({ ended_at: now, winner_id: winnerUserId || null })
        .eq("id", this.state.sessionId);
      if (error) console.error(`[blackwhite:${this.roomId}] game_sessions update:`, error.message);
    }

    // 2) game_session_results
    {
      const { error } = await sb.from("game_session_results").insert(resultRows);
      if (error)
        console.error(`[blackwhite:${this.roomId}] game_session_results insert:`, error.message);
    }

    // 3) blackwhite_games final + 숫자 기록
    {
      const final_a_plays = this.privatePlays.a;
      const final_b_plays = this.privatePlays.b;
      const { error } = await sb
        .from("blackwhite_games")
        .update({
          final_a_plays,
          final_b_plays,
          final_score_a: aScore,
          final_score_b: bScore,
          ended_at: now,
        })
        .eq("session_id", this.state.sessionId);
      if (error) console.error(`[blackwhite:${this.roomId}] blackwhite_games update:`, error.message);
    }

    // 4) blackwhite_rounds (라운드별 숫자 공개)
    {
      const rows = history.map((h) => ({
        session_id: this.state.sessionId,
        round: h.round,
        leader_side: h.leader,
        a_tile: h.aTile,
        b_tile: h.bTile,
        result: h.result,
      }));
      if (rows.length > 0) {
        const { error } = await sb.from("blackwhite_rounds").insert(rows);
        if (error)
          console.error(`[blackwhite:${this.roomId}] blackwhite_rounds insert:`, error.message);
      }
    }

    // 5) rooms
    {
      const { error } = await sb
        .from("rooms")
        .update({ status: "finished", finished_at: now })
        .eq("id", this.state.roomId);
      if (error) console.error(`[blackwhite:${this.roomId}] rooms update:`, error.message);
    }

    // 6) profiles — 연습 세션에서는 skip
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
          console.error(`[blackwhite:${this.roomId}] profiles(${r.user_id}) update:`, error.message);
      }
    }

    console.log(
      `[blackwhite:${this.roomId}] persist complete winner=${winnerSide} rounds=${history.length}`,
    );
    return resultRows.map((r) => ({ userId: r.user_id, pointsAwarded: r.points_awarded }));
  }

  // ------------------------------------------------------------
  // 유틸
  // ------------------------------------------------------------

  private otherSide(s: Side): Side {
    return s === "a" ? "b" : "a";
  }

  private userIdOf(client: Client): string | undefined {
    return (client.userData as { userId?: string } | undefined)?.userId;
  }

  private friendlyError(code: string): string {
    switch (code) {
      case "invalid_range":
        return "타일 번호가 잘못됐습니다.";
      case "already_used":
        return "이미 낸 타일입니다.";
      case "tile_not_in_hand":
        return "보유하지 않은 타일입니다.";
      default:
        return "제출이 거부됐습니다.";
    }
  }
}

// ----------------------------------------------------------------
// payload 파서
// ----------------------------------------------------------------

function parseSubmitTile(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  return p.tile;
}

/* unused import marker to keep TS strict clean */
void ALL_TILES;
void TILES_PER_PLAYER;
