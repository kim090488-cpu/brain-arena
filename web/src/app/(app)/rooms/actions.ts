"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getServiceClient } from "@/lib/supabase/service";

type GameType =
  | "baffle_v1"
  | "wallgo_v1"
  | "sniper_v1"
  | "russian_v1"
  | "cubecount_v1"
  | "pixel_v1"
  | "blackwhite_v1"
  | "archery_v1"
  | "point_omok_v1"
  | "unknown_v1"
  | "tower_equation_v1";

const GAME_LIMITS: Record<GameType, { min: number; max: number }> = {
  baffle_v1: { min: 2, max: 10 },
  wallgo_v1: { min: 2, max: 4 },
  sniper_v1: { min: 2, max: 6 },
  russian_v1: { min: 4, max: 6 },
  cubecount_v1: { min: 2, max: 4 },
  pixel_v1: { min: 4, max: 6 },
  blackwhite_v1: { min: 2, max: 2 },
  archery_v1: { min: 2, max: 2 },
  point_omok_v1: { min: 2, max: 6 },
  unknown_v1: { min: 4, max: 6 },
  tower_equation_v1: { min: 2, max: 6 },
};

function parseGameType(raw: unknown): GameType {
  if (raw === "wallgo_v1") return "wallgo_v1";
  if (raw === "sniper_v1") return "sniper_v1";
  if (raw === "russian_v1") return "russian_v1";
  if (raw === "cubecount_v1") return "cubecount_v1";
  if (raw === "pixel_v1") return "pixel_v1";
  if (raw === "blackwhite_v1") return "blackwhite_v1";
  if (raw === "archery_v1") return "archery_v1";
  if (raw === "point_omok_v1") return "point_omok_v1";
  if (raw === "unknown_v1") return "unknown_v1";
  if (raw === "tower_equation_v1") return "tower_equation_v1";
  return "baffle_v1";
}

export async function createRoom(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const gameType = parseGameType(formData.get("gameType"));
  const limits = GAME_LIMITS[gameType];
  const maxPlayersRaw = Number(formData.get("maxPlayers") ?? limits.min);
  const maxPlayers = Math.min(
    limits.max,
    Math.max(limits.min, Math.floor(maxPlayersRaw)),
  );

  if (!name || name.length > 40) {
    redirect("/rooms/new?error=" + encodeURIComponent("방 이름은 1~40자여야 합니다."));
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 1) rooms insert
  const { data: room, error: roomErr } = await supabase
    .from("rooms")
    .insert({
      host_id: user.id,
      name,
      max_players: maxPlayers,
      is_private: false,
      status: "waiting",
      game_type: gameType,
    })
    .select("id")
    .single();

  if (roomErr || !room) {
    redirect(
      "/rooms/new?error=" + encodeURIComponent(roomErr?.message ?? "방 생성에 실패했습니다."),
    );
  }

  // 2) 방장도 room_players에 자동 참가 (seat 0)
  const { error: joinErr } = await supabase
    .from("room_players")
    .insert({ room_id: room.id, user_id: user.id, seat_index: 0 });

  if (joinErr) {
    // 방만 만들고 참가 실패한 경우 — 방 지우고 에러
    await supabase.from("rooms").delete().eq("id", room.id);
    redirect("/rooms/new?error=" + encodeURIComponent(joinErr.message));
  }

  revalidatePath("/lobby");
  redirect(`/rooms/${room.id}`);
}

/**
 * 방 ID로 참가. 이미 참가한 경우도 성공 처리(멱등).
 */
export async function joinRoomById(roomId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 이미 참가했는지 확인
  const { data: existing } = await supabase
    .from("room_players")
    .select("room_id")
    .eq("room_id", roomId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (existing) {
    return { ok: true as const };
  }

  // 방 상태와 현재 인원 확인
  const { data: room } = await supabase
    .from("rooms")
    .select("id, status, max_players")
    .eq("id", roomId)
    .maybeSingle();

  if (!room) return { ok: false as const, error: "방을 찾을 수 없습니다." };
  if (room.status !== "waiting") return { ok: false as const, error: "이미 시작된 방입니다." };

  const { count } = await supabase
    .from("room_players")
    .select("*", { count: "exact", head: true })
    .eq("room_id", roomId);

  if ((count ?? 0) >= room.max_players) {
    return { ok: false as const, error: "방이 가득 찼습니다." };
  }

  // 빈 seat 찾기 (0 ~ max-1 중 사용 안 된 것)
  const { data: takenSeats } = await supabase
    .from("room_players")
    .select("seat_index")
    .eq("room_id", roomId);

  const used = new Set((takenSeats ?? []).map((r) => r.seat_index));
  let seat = 0;
  while (used.has(seat)) seat++;

  const { error } = await supabase
    .from("room_players")
    .insert({ room_id: roomId, user_id: user.id, seat_index: seat });

  if (error) return { ok: false as const, error: error.message };

  // revalidatePath는 호출자(서버 액션/redirect 측)가 처리한다.
  // 서버 컴포넌트 렌더 중(RoomPage의 자동 참가)에 호출되면 Next.js 16이 거부.
  return { ok: true as const };
}

/**
 * 초대 코드로 참가.
 */
export async function joinByCode(formData: FormData) {
  const code = String(formData.get("code") ?? "").trim().toUpperCase();
  if (!/^[A-F0-9]{6}$/.test(code)) {
    redirect("/lobby?error=" + encodeURIComponent("올바른 6자리 코드를 입력해 주세요."));
  }

  const supabase = await createClient();
  const { data: room } = await supabase
    .from("rooms")
    .select("id")
    .eq("code", code)
    .maybeSingle();

  if (!room) {
    redirect("/lobby?error=" + encodeURIComponent("해당 코드의 방을 찾을 수 없습니다."));
  }

  const result = await joinRoomById(room.id);
  if (!result.ok) {
    redirect("/lobby?error=" + encodeURIComponent(result.error));
  }
  redirect(`/rooms/${room.id}`);
}

export async function leaveRoom(roomId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 내가 방장인지 확인
  const { data: room } = await supabase
    .from("rooms")
    .select("id, host_id, status")
    .eq("id", roomId)
    .maybeSingle();

  if (!room) {
    redirect("/lobby");
  }

  // 나를 참가자에서 제거
  await supabase
    .from("room_players")
    .delete()
    .eq("room_id", roomId)
    .eq("user_id", user.id);

  // 남은 참가자 수 확인
  const { data: remaining } = await supabase
    .from("room_players")
    .select("user_id, joined_at")
    .eq("room_id", roomId)
    .order("joined_at", { ascending: true });

  if (!remaining || remaining.length === 0) {
    // 아무도 없으면 방을 abandoned 처리
    await supabase
      .from("rooms")
      .update({ status: "abandoned", finished_at: new Date().toISOString() })
      .eq("id", roomId);
  } else if (room.host_id === user.id) {
    // 내가 방장이었으면 가장 오래된 참가자로 호스트 이양
    await supabase.from("rooms").update({ host_id: remaining[0].user_id }).eq("id", roomId);
  }

  revalidatePath("/lobby");
  revalidatePath(`/rooms/${roomId}`);
  redirect("/lobby");
}

export async function toggleReady(roomId: string, ready: boolean) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  await supabase
    .from("room_players")
    .update({ is_ready: ready })
    .eq("room_id", roomId)
    .eq("user_id", user.id);

  // UI 반영은 Supabase Realtime이 담당. revalidatePath는 레이스 유발하므로 제거.
}

/**
 * 방장이 호출. 다음을 원자에 가깝게 수행한다:
 *   1) 방이 waiting 상태이고 내가 host인지 검증
 *   2) 참가자 2명 이상, 방장 제외 전원 ready인지 검증
 *   3) game_sessions row 생성 (game_type='baffle_v1', player_order는 seat_index 순)
 *   4) rooms.status='in_game', started_at=now()
 *   5) /game/[sessionId] 로 리다이렉트
 *
 * RLS: game_sessions 쓰기는 service_role 전용이므로 service client 사용.
 * 실제 게임 규칙(stock_game_rules) 생성은 서버(BaffleGameRoom)의 onCreate에서 Phase 4 구현.
 */
export async function startGame(roomId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 1) 방 상태 확인
  const { data: room, error: roomErr } = await supabase
    .from("rooms")
    .select("id, host_id, status, max_players, game_type")
    .eq("id", roomId)
    .maybeSingle();

  if (roomErr || !room) {
    redirect("/lobby?error=" + encodeURIComponent("방을 찾을 수 없습니다."));
  }
  if (room.host_id !== user.id) {
    redirect(`/rooms/${roomId}?error=` + encodeURIComponent("방장만 시작할 수 있습니다."));
  }
  if (room.status !== "waiting") {
    redirect(`/rooms/${roomId}?error=` + encodeURIComponent("이미 시작된 방입니다."));
  }

  const gameType: GameType = parseGameType(room.game_type);
  const limits = GAME_LIMITS[gameType];

  // 2) 참가자 로드 (seat_index 순)
  const { data: players } = await supabase
    .from("room_players")
    .select("user_id, seat_index, is_ready")
    .eq("room_id", roomId)
    .order("seat_index", { ascending: true });

  if (!players || players.length < limits.min) {
    redirect(
      `/rooms/${roomId}?error=` +
        encodeURIComponent(`최소 ${limits.min}명이 필요합니다.`),
    );
  }
  if (players.length > limits.max) {
    redirect(
      `/rooms/${roomId}?error=` +
        encodeURIComponent(`이 게임은 최대 ${limits.max}명까지만 가능합니다.`),
    );
  }

  const allReady = players.every((p) => p.is_ready || p.user_id === room.host_id);
  if (!allReady) {
    redirect(`/rooms/${roomId}?error=` + encodeURIComponent("모두 준비해야 시작할 수 있습니다."));
  }

  // 3) game_sessions insert (service_role)
  const playerOrder = players.map((p) => p.user_id);
  const service = getServiceClient();
  const { data: session, error: sessionErr } = await service
    .from("game_sessions")
    .insert({
      room_id: roomId,
      game_type: gameType,
      player_order: playerOrder,
    })
    .select("id")
    .single();

  if (sessionErr || !session) {
    redirect(
      `/rooms/${roomId}?error=` +
        encodeURIComponent(sessionErr?.message ?? "게임 생성에 실패했습니다."),
    );
  }

  // 4) rooms 상태 전환
  const { error: updErr } = await service
    .from("rooms")
    .update({ status: "in_game", started_at: new Date().toISOString() })
    .eq("id", roomId);

  if (updErr) {
    await service.from("game_sessions").delete().eq("id", session.id);
    redirect(`/rooms/${roomId}?error=` + encodeURIComponent(updErr.message));
  }

  revalidatePath(`/rooms/${roomId}`);
  revalidatePath("/lobby");
  redirect(`/game/${session.id}`);
}

// ================================================================
// AI 봇: 방에 추가
// ================================================================

/**
 * 방에 AI 봇 플레이어 추가.
 * 호스트만 호출 가능. profiles 의 is_bot=true 중 아직 이 방에 없는 봇 1명을 random seat에 insert.
 * 봇은 is_ready=true 로 바로 시작 준비됨.
 */
export async function addBotToRoom(
  roomId: string,
): Promise<{ ok: true; botUserId: string } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();

  // 1) 방 상태 확인 + 호스트 권한 체크
  const { data: room } = await service
    .from("rooms")
    .select("id, host_id, status, max_players")
    .eq("id", roomId)
    .maybeSingle();
  if (!room) return { ok: false, error: "방을 찾을 수 없습니다." };
  if (room.status !== "waiting") return { ok: false, error: "이미 시작된 방입니다." };
  if (room.host_id !== user.id) return { ok: false, error: "방장만 AI를 추가할 수 있습니다." };

  // 2) 현재 참가자 조회
  const { data: cur } = await service
    .from("room_players")
    .select("user_id, seat_index")
    .eq("room_id", roomId);
  const current = cur ?? [];
  if (current.length >= room.max_players) {
    return { ok: false, error: "방이 가득 찼습니다." };
  }

  // 3) 이 방에 아직 없는 봇 1명 pick
  const takenUserIds = new Set(current.map((p) => p.user_id));
  const { data: bots } = await service
    .from("profiles")
    .select("id")
    .eq("is_bot", true);
  const available = (bots ?? []).filter((b) => !takenUserIds.has(b.id));
  if (available.length === 0) return { ok: false, error: "사용 가능한 AI 봇이 없습니다." };
  const chosen = available[Math.floor(Math.random() * available.length)];

  // 4) 빈 seat 찾기
  const usedSeats = new Set(current.map((p) => p.seat_index));
  let seat = 0;
  while (usedSeats.has(seat)) seat++;

  // 5) insert — 봇은 is_ready=true 로 바로 준비 완료
  const { error } = await service.from("room_players").insert({
    room_id: roomId,
    user_id: chosen.id,
    seat_index: seat,
    is_ready: true,
  });
  if (error) return { ok: false, error: error.message };

  revalidatePath(`/rooms/${roomId}`);
  return { ok: true, botUserId: chosen.id };
}

// ================================================================
// 흑과 백: 재대결 + 빠른 매칭
// ================================================================

/**
 * 재대결 요청. 양쪽 모두 BlackWhiteRoom 안에서 `rematch` 메시지로 상태를 켠 뒤
 * 어느 쪽이든 이 서버액션을 호출하면 새 room/session을 생성한다.
 * race는 `rooms.rematch_from` UNIQUE 인덱스로 차단 — 늦게 호출한 쪽은 이미
 * 만들어진 session을 찾아 그쪽으로 redirect.
 */
export async function requestRematch(
  oldRoomId: string,
): Promise<{ ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();

  // 0) 이미 만들어진 재대결 방이 있으면 그쪽으로.
  {
    const { data: existing } = await service
      .from("rooms")
      .select("id")
      .eq("rematch_from", oldRoomId)
      .maybeSingle();
    if (existing) {
      const { data: existingSession } = await service
        .from("game_sessions")
        .select("id, ended_at")
        .eq("room_id", existing.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existingSession && !existingSession.ended_at) {
        redirect(`/game/${existingSession.id}`);
      }
    }
  }

  // 1) old_room의 참가자 정보 로드
  const { data: oldRoom } = await service
    .from("rooms")
    .select("id, host_id, game_type")
    .eq("id", oldRoomId)
    .maybeSingle();
  if (!oldRoom) return { ok: false, error: "이전 방을 찾을 수 없습니다." };
  if (oldRoom.game_type !== "blackwhite_v1" && oldRoom.game_type !== "archery_v1") {
    return { ok: false, error: "흑과 백/수식 양궁만 재대결을 지원합니다." };
  }
  const prevGameType = oldRoom.game_type as "blackwhite_v1" | "archery_v1";

  const { data: oldPlayers } = await service
    .from("room_players")
    .select("user_id, seat_index")
    .eq("room_id", oldRoomId)
    .order("seat_index", { ascending: true });
  if (!oldPlayers || (oldPlayers.length !== 2 && oldPlayers.length !== 4)) {
    return { ok: false, error: "참가자 정보가 올바르지 않습니다." };
  }
  if (!oldPlayers.some((p) => p.user_id === user.id)) {
    return { ok: false, error: "해당 방에 참가하지 않았습니다." };
  }

  // 2) 새 room 생성 (rematch_from UNIQUE → 두 번째 호출은 23505로 실패)
  const rematchName = prevGameType === "blackwhite_v1" ? "흑과 백 재대결" : "수식 양궁 재대결";
  const { data: newRoom, error: newRoomErr } = await service
    .from("rooms")
    .insert({
      host_id: oldPlayers[0].user_id,
      name: rematchName,
      max_players: oldPlayers.length,
      is_private: true,
      status: "in_game",
      game_type: prevGameType,
      rematch_from: oldRoomId,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (newRoomErr || !newRoom) {
    // race: 상대가 먼저 생성 완료 → 다시 조회
    const { data: raced } = await service
      .from("rooms")
      .select("id")
      .eq("rematch_from", oldRoomId)
      .maybeSingle();
    if (raced) {
      const { data: rSession } = await service
        .from("game_sessions")
        .select("id, ended_at")
        .eq("room_id", raced.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (rSession && !rSession.ended_at) redirect(`/game/${rSession.id}`);
    }
    return { ok: false, error: newRoomErr?.message ?? "새 방 생성 실패" };
  }

  // 3) room_players (전원 삽입, 원래 seat 유지)
  const rpRows = oldPlayers.map((p) => ({
    room_id: newRoom.id,
    user_id: p.user_id,
    seat_index: p.seat_index,
    is_ready: true,
  }));
  const { error: rpErr } = await service.from("room_players").insert(rpRows);
  if (rpErr) {
    await service.from("rooms").delete().eq("id", newRoom.id);
    return { ok: false, error: rpErr.message };
  }

  // 4) game_sessions 생성 (archery는 1v1 선 랜덤 아님 - side가 seat로 결정됨)
  const playerOrder = oldPlayers.map((p) => p.user_id);
  const { data: newSession, error: sErr } = await service
    .from("game_sessions")
    .insert({
      room_id: newRoom.id,
      game_type: prevGameType,
      player_order: playerOrder,
    })
    .select("id")
    .single();
  if (sErr || !newSession) {
    await service.from("room_players").delete().eq("room_id", newRoom.id);
    await service.from("rooms").delete().eq("id", newRoom.id);
    return { ok: false, error: sErr?.message ?? "세션 생성 실패" };
  }

  revalidatePath("/lobby");
  redirect(`/game/${newSession.id}`);
}

/**
 * 빠른 매칭 큐에 진입/pop. 큐에 그 게임의 최소 인원(minPlayers)만큼 모이면 즉시 매칭.
 * 없으면 큐에 insert하고 'waiting' 반환. 클라는 checkQuickMatch로 폴링.
 *
 * 모든 게임 지원 (각 게임별 minPlayers 기준):
 *   baffle 2, wallgo 2, sniper 2, russian 4, cubecount 2, pixel 4, blackwhite 2, archery 2
 */
const QUICK_MATCH_GAME_NAME: Record<GameType, string> = {
  baffle_v1: "배틀주식 빠른 매칭",
  wallgo_v1: "벽바둑 빠른 매칭",
  sniper_v1: "스나이퍼 홀덤 빠른 매칭",
  russian_v1: "러시안 룰렛 빠른 매칭",
  cubecount_v1: "큐브 세기 빠른 매칭",
  pixel_v1: "픽셀 넘버 빠른 매칭",
  blackwhite_v1: "흑과 백 빠른 매칭",
  archery_v1: "수식 양궁 빠른 매칭",
  point_omok_v1: "포인트 오목 빠른 매칭",
  unknown_v1: "언노운 빠른 매칭",
  tower_equation_v1: "수식 타워 빠른 매칭",
};

export async function joinQuickMatch(
  gameType: string,
): Promise<{ status: "waiting" } | { status: "error"; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { status: "error", error: "로그인이 필요합니다." };

  // GameType 체크
  const gt: GameType | null = ([
    "baffle_v1",
    "wallgo_v1",
    "sniper_v1",
    "russian_v1",
    "cubecount_v1",
    "pixel_v1",
    "blackwhite_v1",
    "archery_v1",
    "point_omok_v1",
    "unknown_v1",
    "tower_equation_v1",
  ] as const).includes(gameType as GameType)
    ? (gameType as GameType)
    : null;
  if (!gt) return { status: "error", error: "지원하지 않는 게임입니다." };

  const required = GAME_LIMITS[gt].min;
  const service = getServiceClient();

  // 1) 내 자리를 큐에 upsert (이미 있어도 OK)
  await service
    .from("quick_match_queue")
    .upsert({ user_id: user.id, game_type: gt });

  // 2) 큐에서 required명을 뽑는다(가장 오래 대기한 사람 우선). 나보다 오래 대기한 required-1명 필요.
  const { data: others } = await service
    .from("quick_match_queue")
    .select("user_id, created_at")
    .eq("game_type", gt)
    .neq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(required - 1);

  if (!others || others.length < required - 1) {
    return { status: "waiting" };
  }
  const opponentIds = others.map((o) => o.user_id);
  const allIds = [user.id, ...opponentIds];

  // 3) required명 전원을 큐에서 atomic 제거 (race: required명 모두 삭제돼야 성공)
  const { data: deleted } = await service
    .from("quick_match_queue")
    .delete()
    .in("user_id", allIds)
    .eq("game_type", gt)
    .select();

  if (!deleted || deleted.length !== required) {
    // 누군가 먼저 매칭됨 → 내 자리는 위 upsert가 이미 복구함
    return { status: "waiting" };
  }

  // 4) 새 room + room_players + game_sessions. host는 첫 번째 상대(가장 오래 대기한 사람)
  const hostId = opponentIds[0] ?? user.id;
  const roomName = QUICK_MATCH_GAME_NAME[gt];
  const { data: newRoom, error: newRoomErr } = await service
    .from("rooms")
    .insert({
      host_id: hostId,
      name: roomName,
      max_players: required,
      is_private: true,
      status: "in_game",
      game_type: gt,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (newRoomErr || !newRoom) {
    return { status: "error", error: newRoomErr?.message ?? "방 생성 실패" };
  }

  // host가 seat 0, 그 뒤 나머지 (큐 대기 순서) 그리고 마지막에 내가 들어감
  const orderedIds = [...opponentIds, user.id]; // length === required
  const rpRows = orderedIds.map((uid, i) => ({
    room_id: newRoom.id,
    user_id: uid,
    seat_index: i,
    is_ready: true,
  }));
  const { error: rpErr } = await service.from("room_players").insert(rpRows);
  if (rpErr) {
    await service.from("rooms").delete().eq("id", newRoom.id);
    return { status: "error", error: rpErr.message };
  }

  const { data: newSession, error: sErr } = await service
    .from("game_sessions")
    .insert({
      room_id: newRoom.id,
      game_type: gt,
      player_order: orderedIds,
    })
    .select("id")
    .single();
  if (sErr || !newSession) {
    await service.from("room_players").delete().eq("room_id", newRoom.id);
    await service.from("rooms").delete().eq("id", newRoom.id);
    return { status: "error", error: sErr?.message ?? "세션 생성 실패" };
  }

  redirect(`/game/${newSession.id}`);
}

/** 빠른 매칭 폴링용. 내가 참가한 최근 미종료 세션을 찾아 redirect. 없으면 'waiting'. */
export async function checkQuickMatch(
  gameType: string,
): Promise<{ status: "waiting" }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { status: "waiting" };

  const service = getServiceClient();
  const { data: sessions } = await service
    .from("game_sessions")
    .select("id, player_order, game_type, ended_at, created_at")
    .eq("game_type", gameType)
    .is("ended_at", null)
    .order("created_at", { ascending: false })
    .limit(10);

  const found = sessions?.find((s) => {
    const order = (s.player_order ?? []) as string[];
    return order.includes(user.id);
  });
  if (found) redirect(`/game/${found.id}`);
  return { status: "waiting" };
}

/** 빠른 매칭 취소 — 큐에서 내 자리 제거. */
export async function cancelQuickMatch(gameType: string): Promise<{ ok: true }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: true };
  const service = getServiceClient();
  await service
    .from("quick_match_queue")
    .delete()
    .eq("user_id", user.id)
    .eq("game_type", gameType);
  return { ok: true };
}
