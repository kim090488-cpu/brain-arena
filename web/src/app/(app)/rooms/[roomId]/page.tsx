import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { joinRoomById } from "../actions";
import { RoomClient } from "./RoomClient";

export const instant = false;

type Params = Promise<{ roomId: string }>;
type SearchParams = Promise<{ error?: string }>;

export type RoomInfo = {
  id: string;
  code: string;
  name: string;
  host_id: string;
  max_players: number;
  status: string;
  game_type: string;
};

export type RoomPlayerRow = {
  room_id: string;
  user_id: string;
  seat_index: number;
  is_ready: boolean;
  joined_at: string;
  profile: { username: string; avatar_url: string | null; level: number } | null;
};

export default async function RoomPage(props: {
  params: Params;
  searchParams: SearchParams;
}) {
  await connection();
  const { roomId } = await props.params;
  const { error: searchError } = await props.searchParams;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 방 존재 확인
  const { data: room } = await supabase
    .from("rooms")
    .select("id, code, name, host_id, max_players, status, game_type")
    .eq("id", roomId)
    .maybeSingle<RoomInfo>();

  if (!room) notFound();
  if (room.status !== "waiting") {
    redirect("/lobby?error=" + encodeURIComponent("이미 시작되었거나 종료된 방입니다."));
  }

  // 자동 참가 시도 (멱등)
  const joinResult = await joinRoomById(roomId);
  if (!joinResult.ok) {
    redirect("/lobby?error=" + encodeURIComponent(joinResult.error));
  }

  // 초기 참가자 로드
  const { data: rawPlayers } = await supabase
    .from("room_players")
    .select(
      `room_id, user_id, seat_index, is_ready, joined_at,
       profile:profiles!room_players_user_id_fkey(username, avatar_url, level)`,
    )
    .eq("room_id", roomId)
    .order("seat_index", { ascending: true });

  const players = (rawPlayers as unknown as RoomPlayerRow[] | null) ?? [];

  return (
    <RoomClient
      room={room}
      initialPlayers={players}
      currentUserId={user.id}
      initialError={searchError ?? null}
    />
  );
}
