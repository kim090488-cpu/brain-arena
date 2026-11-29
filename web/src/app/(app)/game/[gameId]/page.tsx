import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import GameClientLoader from "./GameClientLoader";
import WallGoClientLoader from "./wallgo/WallGoClientLoader";
import SniperClientLoader from "./sniper/SniperClientLoader";
import RussianClientLoader from "./russian/RussianClientLoader";
import CubeCountClientLoader from "./cube-count/CubeCountClientLoader";
import PixelClientLoader from "./pixel/PixelClientLoader";
import BlackWhiteClientLoader from "./blackwhite/BlackWhiteClientLoader";
import ArcheryClientLoader from "./archery/ArcheryClientLoader";
import OmokClientLoader from "./omok/OmokClientLoader";
import UnknownClientLoader from "./unknown/UnknownClientLoader";
import TowerClientLoader from "./tower/TowerClientLoader";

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

  const commonProps = {
    gameId: game.id,
    roomId: game.room_id,
    accessToken: session.access_token,
    colyseusUrl,
    currentUserId: user.id,
    alreadyEnded: !!game.ended_at,
  };

  if (game.game_type === "wallgo_v1") {
    return <WallGoClientLoader {...commonProps} />;
  }
  if (game.game_type === "sniper_v1") {
    return <SniperClientLoader {...commonProps} />;
  }
  if (game.game_type === "russian_v1") {
    return <RussianClientLoader {...commonProps} />;
  }
  if (game.game_type === "cubecount_v1") {
    return <CubeCountClientLoader {...commonProps} />;
  }
  if (game.game_type === "pixel_v1") {
    return <PixelClientLoader {...commonProps} />;
  }
  if (game.game_type === "blackwhite_v1") {
    return <BlackWhiteClientLoader {...commonProps} />;
  }
  if (game.game_type === "archery_v1") {
    return <ArcheryClientLoader {...commonProps} />;
  }
  if (game.game_type === "point_omok_v1") {
    return <OmokClientLoader {...commonProps} />;
  }
  if (game.game_type === "unknown_v1") {
    return <UnknownClientLoader {...commonProps} />;
  }
  if (game.game_type === "tower_equation_v1") {
    return <TowerClientLoader {...commonProps} />;
  }
  // 기본(baffle_v1 포함): 기존 로더
  return <GameClientLoader {...commonProps} />;
}
