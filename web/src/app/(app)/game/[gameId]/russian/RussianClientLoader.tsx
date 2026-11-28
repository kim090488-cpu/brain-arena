"use client";

import dynamic from "next/dynamic";

const RussianClient = dynamic(
  () => import("./RussianClient").then((m) => m.RussianClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-6xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          러시안 룰렛 화면 로딩 중…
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

export default function RussianClientLoader(props: Props) {
  return <RussianClient {...props} />;
}
