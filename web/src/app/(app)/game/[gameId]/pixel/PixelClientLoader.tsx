"use client";

import dynamic from "next/dynamic";

const PixelClient = dynamic(
  () => import("./PixelClient").then((m) => m.PixelClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-6xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          픽셀 넘버 화면 로딩 중…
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

export default function PixelClientLoader(props: Props) {
  return <PixelClient {...props} />;
}
