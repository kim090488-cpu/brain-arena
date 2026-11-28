"use client";

import dynamic from "next/dynamic";

const SniperClient = dynamic(
  () => import("./SniperClient").then((m) => m.SniperClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-6xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          스나이퍼 홀덤 화면 로딩 중…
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

export default function SniperClientLoader(props: Props) {
  return <SniperClient {...props} />;
}
