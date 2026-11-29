"use client";

import dynamic from "next/dynamic";

const TowerClient = dynamic(
  () => import("./TowerClient").then((m) => m.TowerClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-5xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          수식 타워 로딩 중…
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

export default function TowerClientLoader(props: Props) {
  return <TowerClient {...props} />;
}
