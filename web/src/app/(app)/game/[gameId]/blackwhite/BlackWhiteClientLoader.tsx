"use client";

import dynamic from "next/dynamic";

const BlackWhiteClient = dynamic(
  () => import("./BlackWhiteClient").then((m) => m.BlackWhiteClient),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-4xl px-6 py-6">
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          흑과 백 로딩 중…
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

export default function BlackWhiteClientLoader(props: Props) {
  return <BlackWhiteClient {...props} />;
}
