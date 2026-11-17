import { Room, Client } from "colyseus";
import { BoardCell, GameState, PlayerState } from "../schema/GameState";
import { getServiceClient } from "../lib/supabase";
import { verifySupabaseJwt, type VerifiedUser } from "../lib/auth";

type CreateOptions = {
  gameId: string;
};

type JoinOptions = {
  token: string;
};

type BoardLayoutCell = {
  index: number;
  type: string;
  subtype?: string;
};

/**
 * Phase 3 GameRoom.
 * - 방 1개 = games 테이블 1 row.
 * - onAuth에서 Supabase JWT 검증, onJoin에서 games.player_order 소속 확인.
 * - 연결 끊김 시 60초 재접속 유예.
 *
 * Phase 4 이후에서 추가될 것:
 *   - 턴 타이머/주사위/이동
 *   - 미니게임 생성/채점
 *   - 게임 종료 시 Supabase game_results 영속화
 */
export class GameRoom extends Room<GameState> {
  state = new GameState();
  maxClients = 8;
  autoDispose = true;

  /** games.player_order (uuid[]) — onCreate 때 저장. onJoin에서 참가자 검증용. */
  private playerOrder: string[] = [];

  async onCreate(options: CreateOptions) {
    if (!options?.gameId) {
      throw new Error("gameId is required");
    }

    const sb = getServiceClient();
    const { data: game, error } = await sb
      .from("games")
      .select("id, room_id, mode, board_layout, player_order, started_at, ended_at")
      .eq("id", options.gameId)
      .maybeSingle();

    if (error) throw new Error(`load game failed: ${error.message}`);
    if (!game) throw new Error(`game ${options.gameId} not found`);
    if (game.ended_at) throw new Error(`game ${options.gameId} already ended`);

    this.state.gameId = game.id;
    this.state.roomId = game.room_id;
    this.state.mode = game.mode;
    this.state.phase = "waiting";
    this.state.round = 0;

    const layout = (game.board_layout ?? []) as BoardLayoutCell[];
    for (const cell of layout) {
      const bc = new BoardCell();
      bc.index = cell.index;
      bc.type = cell.type;
      bc.subtype = cell.subtype ?? "";
      this.state.board.push(bc);
    }

    this.playerOrder = (game.player_order ?? []) as string[];

    this.setMetadata({ gameId: game.id, roomId: game.room_id });

    // 간단한 왕복 메시지. 연결 테스트/하트비트.
    this.onMessage("ping", (client) => {
      client.send("pong", { ts: Date.now() });
    });

    console.log(
      `[game:${this.roomId}] created for gameId=${game.id} players=${this.playerOrder.length} cells=${this.state.board.length}`,
    );
  }

  async onAuth(_client: Client, options: JoinOptions): Promise<VerifiedUser> {
    if (!options?.token) {
      throw new Error("token is required");
    }
    return await verifySupabaseJwt(options.token);
  }

  async onJoin(client: Client, _options: JoinOptions, auth: VerifiedUser) {
    const idx = this.playerOrder.indexOf(auth.userId);
    if (idx === -1) {
      throw new Error("not a participant of this game");
    }

    client.userData = { userId: auth.userId };

    // 재접속: 이미 state에 있으면 connected 복구
    const existing = this.state.players.get(auth.userId);
    if (existing) {
      existing.connected = true;
      console.log(`[game:${this.roomId}] reconnect ${auth.userId}`);
      return;
    }

    // 최초 입장: 프로필 로드 후 플레이어 추가
    const sb = getServiceClient();
    const { data: profile } = await sb
      .from("profiles")
      .select("username, avatar_url")
      .eq("id", auth.userId)
      .maybeSingle();

    const p = new PlayerState();
    p.userId = auth.userId;
    p.nickname = profile?.username ?? `player-${auth.userId.slice(0, 4)}`;
    p.avatarUrl = profile?.avatar_url ?? "";
    p.sessionIndex = idx;
    p.position = 0;
    p.score = 0;
    p.connected = true;
    this.state.players.set(auth.userId, p);

    console.log(
      `[game:${this.roomId}] join ${p.nickname} (${auth.userId}) seat=${idx} total=${this.state.players.size}/${this.playerOrder.length}`,
    );
  }

  async onLeave(client: Client, consented: boolean) {
    const userId = (client.userData as { userId?: string } | undefined)?.userId;
    if (!userId) return;

    const p = this.state.players.get(userId);
    if (!p) return;

    p.connected = false;
    console.log(`[game:${this.roomId}] leave ${userId} consented=${consented}`);

    // 의도적 퇴장(leave API 호출) → 즉시 제거
    if (consented) {
      this.state.players.delete(userId);
      return;
    }

    // 끊김 → 60초 재접속 유예
    try {
      await this.allowReconnection(client, 60);
      const q = this.state.players.get(userId);
      if (q) q.connected = true;
      console.log(`[game:${this.roomId}] reconnected ${userId}`);
    } catch {
      // 재접속 실패 — 플레이어는 state에 남겨두되 connected=false 유지.
      // Phase 4에서 "3턴 미입장 → 자동 포기" 룰 추가 예정.
      console.log(`[game:${this.roomId}] reconnection timeout ${userId}`);
    }
  }

  onDispose() {
    console.log(`[game:${this.roomId}] disposed gameId=${this.state.gameId}`);
  }
}
