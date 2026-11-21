"use client";

import dynamic from "next/dynamic";

/**
 * 클라이언트 래퍼. "use client"이므로 여기선 next/dynamic의 ssr:false 사용 가능.
 * colyseus.js가 Node.js SSR 중에 import되지 않도록 격리.
 */
const GameClient = dynamic(
  () => import("./GameClient").then((m) => m.GameClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-6xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          게임 화면 로딩 중…
        </div>
      </div>
    ),
  },
);

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

export default function GameClientLoader(props: Props) {
  return <GameClient {...props} />;
}
