"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getServiceClient } from "@/lib/supabase/service";

type CreateRoomInput = {
  name: string;
  maxPlayers: number;
};

export async function createRoom(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const maxPlayersRaw = Number(formData.get("maxPlayers") ?? 6);
  const maxPlayers = Math.min(8, Math.max(2, Math.floor(maxPlayersRaw)));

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
    .select("id, host_id, status, max_players")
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

  // 2) 참가자 로드 (seat_index 순)
  const { data: players } = await supabase
    .from("room_players")
    .select("user_id, seat_index, is_ready")
    .eq("room_id", roomId)
    .order("seat_index", { ascending: true });

  if (!players || players.length < 2) {
    redirect(`/rooms/${roomId}?error=` + encodeURIComponent("최소 2명이 필요합니다."));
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
      game_type: "baffle_v1",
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
