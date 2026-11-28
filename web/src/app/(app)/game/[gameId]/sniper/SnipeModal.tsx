"use client";

import { useState } from "react";
import { HAND_RANK_LABELS, HandRankLabel, PLAYER_ACCENT, rankKr } from "./logic";

type PlayerOption = {
  userId: string;
  nickname: string;
  sessionIndex: number;
  folded: boolean;
  isMe: boolean;
};

type Props = {
  players: PlayerOption[];
  deadline: number;
  now: number;
  submitted: boolean;
  onSubmit: (target: string, predicted: HandRankLabel) => void;
  onSkip: () => void;
};

export function SnipeModal({ players, deadline, now, submitted, onSubmit, onSkip }: Props) {
  const [target, setTarget] = useState<string | null>(null);
  const [predicted, setPredicted] = useState<HandRankLabel | null>(null);
  const [confirming, setConfirming] = useState(false);

  const remainMs = Math.max(0, deadline - now);
  const seconds = Math.ceil(remainMs / 1000);

  const targets = players.filter((p) => !p.isMe && !p.folded);

  const canSubmit = target !== null && predicted !== null;

  if (submitted) {
    return (
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-4">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6 text-center">
          <p className="text-xs uppercase tracking-widest text-zinc-500">저격 단계</p>
          <h2 className="mt-1 text-2xl font-semibold text-zinc-100">제출 완료</h2>
          <p className="mt-2 text-sm text-zinc-400">
            다른 플레이어의 제출을 기다리는 중…
          </p>
          <p className="mt-4 font-mono text-sm text-zinc-500">남은 {seconds}s</p>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-4">
      <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
        <div className="mb-3 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-widest text-amber-400">저격 단계</p>
            <h2 className="text-xl font-semibold text-zinc-100">상대의 족보를 저격하세요</h2>
          </div>
          <span className="font-mono text-sm text-zinc-400">남은 {seconds}s</span>
        </div>

        <section className="mb-3">
          <h3 className="mb-1.5 text-xs uppercase tracking-widest text-zinc-400">1. 대상 선택</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {targets.length === 0 ? (
              <p className="col-span-full text-sm text-zinc-500">저격할 수 있는 상대가 없습니다.</p>
            ) : (
              targets.map((p) => {
                const accent = PLAYER_ACCENT[p.sessionIndex] ?? PLAYER_ACCENT[0];
                const active = target === p.userId;
                return (
                  <button
                    key={p.userId}
                    type="button"
                    onClick={() => setTarget(p.userId)}
                    className={`rounded-lg border p-2 text-left transition ${
                      active
                        ? `${accent.bg} border-transparent ring-2 ${accent.ring}`
                        : "border-white/10 bg-black/30 hover:border-white/20"
                    }`}
                  >
                    <div className={`text-sm font-semibold ${active ? accent.text : "text-zinc-100"}`}>
                      {p.nickname}
                    </div>
                    <div className="text-[10px] text-zinc-500">seat {p.sessionIndex + 1}</div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section className="mb-4">
          <h3 className="mb-1.5 text-xs uppercase tracking-widest text-zinc-400">2. 예상 족보</h3>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {HAND_RANK_LABELS.map((r) => {
              const active = predicted === r;
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPredicted(r)}
                  className={`rounded-md border px-2 py-2 text-sm transition ${
                    active
                      ? "border-amber-400 bg-amber-500/15 text-amber-100"
                      : "border-white/10 bg-black/30 text-zinc-200 hover:border-white/20"
                  }`}
                >
                  {rankKr(r)}
                </button>
              );
            })}
          </div>
        </section>

        {confirming ? (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
            <p className="mb-2">
              <span className="font-semibold">
                {targets.find((t) => t.userId === target)?.nickname}
              </span>
              의 족보를 <span className="font-semibold">{predicted && rankKr(predicted)}</span>로 저격합니다.
            </p>
            <p className="mb-3 text-xs text-amber-300/80">
              적중 시 상대 패배 처리, 실패 시 저격 횟수만 통계에 기록됩니다.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="flex-1 rounded-md border border-white/10 py-1.5 text-sm text-zinc-300 hover:bg-white/5"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => {
                  if (target && predicted) onSubmit(target, predicted);
                }}
                className="flex-1 rounded-md bg-amber-500 py-1.5 text-sm font-semibold text-black hover:bg-amber-400"
              >
                확정 저격
              </button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onSkip}
              className="flex-1 rounded-md border border-white/10 py-2 text-sm text-zinc-300 hover:bg-white/5"
            >
              저격 건너뛰기
            </button>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => setConfirming(true)}
              className="flex-1 rounded-md bg-amber-500 py-2 text-sm font-semibold text-black transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-500"
            >
              저격 선언
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
