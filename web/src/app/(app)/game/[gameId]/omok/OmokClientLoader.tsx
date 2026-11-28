"use client";

import dynamic from "next/dynamic";

const OmokClient = dynamic(() => import("./OmokClient").then((m) => m.OmokClient), {
  ssr: false,
  loading: () => (
    <div className="mx-auto w-full max-w-5xl px-6 py-6">
      <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
        포인트 오목 로딩 중…
      </div>
    </div>
  ),
});

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

export default function OmokClientLoader(props: Props) {
  return <OmokClient {...props} />;
}
