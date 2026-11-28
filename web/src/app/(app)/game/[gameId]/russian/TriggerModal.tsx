"use client";

import { useState } from "react";
import { PLAYER_ACCENT } from "./logic";

type PlayerOption = {
  userId: string;
  nickname: string;
  sessionIndex: number;
  alive: boolean;
  isMe: boolean;
};

type Props = {
  players: PlayerOption[];
  pointer: number;
  deadline: number;
  now: number;
  onSubmit: (target: string) => void;
};

export function TriggerModal({ players, pointer, deadline, now, onSubmit }: Props) {
  const [target, setTarget] = useState<string | null>(null);
  const seconds = Math.ceil(Math.max(0, deadline - now) / 1000);
  const alive = players.filter((p) => p.alive);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-4">
      <div className="w-full max-w-xl rounded-2xl border border-rose-500/30 bg-zinc-900 p-5 shadow-2xl">
        <div className="mb-3 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-widest text-rose-400">방아쇠 단계</p>
            <h2 className="text-xl font-semibold text-zinc-100">누구에게 쏠지 선택하세요</h2>
          </div>
          <span className="font-mono text-sm text-zinc-400">남은 {seconds}s</span>
        </div>

        <p className="mb-3 text-xs text-zinc-400">
          현재 실린더 포인터: <span className="font-mono text-amber-300">{pointer + 1}번</span>.
          무응답 시 자기 자신이 타겟이 됩니다.
        </p>

        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {alive.map((p) => {
            const accent = PLAYER_ACCENT[p.sessionIndex] ?? PLAYER_ACCENT[0];
            const active = target === p.userId;
            return (
              <button
                key={p.userId}
                type="button"
                onClick={() => setTarget(p.userId)}
                className={`rounded-lg border p-2.5 text-left transition ${
                  active
                    ? `${accent.bg} border-transparent ring-2 ${accent.ring}`
                    : "border-white/10 bg-black/30 hover:border-white/20"
                }`}
              >
                <div className={`text-sm font-semibold ${active ? accent.text : "text-zinc-100"}`}>
                  {p.nickname}
                  {p.isMe && (
                    <span className="ml-1 rounded bg-cyan-500/20 px-1 py-0 text-[9px] text-cyan-300">
                      나
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-zinc-500">seat {p.sessionIndex + 1}</div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={!target}
          onClick={() => target && onSubmit(target)}
          className="w-full rounded-md bg-rose-500 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-500"
        >
          방아쇠 당기기
        </button>
      </div>
    </div>
  );
}
