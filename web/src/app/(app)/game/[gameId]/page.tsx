import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import dynamic from "next/dynamic";
import { createClient } from "@/lib/supabase/server";

// GameClient는 colyseus.js를 import하는데, Next.js SSR 중에 Node 환경에서
// 평가되면 "Node.js detected but native WebSocket not found" 경고가 뜬다.
// 브라우저에서만 돌리면 되므로 ssr:false로 동적 로드.
const GameClient = dynamic(
  () => import("./GameClient").then((m) => m.GameClient),
  { ssr: false },
);

export const instant = false;

type Params = Promise<{ gameId: string }>;

export default async function GamePage(props: { params: Params }) {
  await connection();
  const { gameId } = await props.params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // 게임 세션 메타 로드 (RLS: 참가자만 SELECT 가능)
  const { data: game } = await supabase
    .from("game_sessions")
    .select("id, room_id, game_type, player_order, started_at, ended_at")
    .eq("id", gameId)
    .maybeSingle();

  if (!game) notFound();

  const order = (game.player_order ?? []) as string[];
  if (!order.includes(user.id)) {
    redirect("/lobby?error=" + encodeURIComponent("이 게임에 참가하고 있지 않습니다."));
  }

  // Colyseus 접속에 쓸 access_token
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.access_token) {
    redirect("/auth/login");
  }

  const colyseusUrl =
    process.env.NEXT_PUBLIC_COLYSEUS_URL ?? "ws://localhost:2567";

  return (
    <GameClient
      gameId={game.id}
      roomId={game.room_id}
      accessToken={session.access_token}
      colyseusUrl={colyseusUrl}
      currentUserId={user.id}
      alreadyEnded={!!game.ended_at}
    />
  );
}
