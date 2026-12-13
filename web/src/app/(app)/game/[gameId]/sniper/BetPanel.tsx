"use client";

import { useState } from "react";

type Props = {
  disabled: boolean;
  disabledReason?: string;
  myChips: number;
  myCurrentBet: number;
  currentMaxBet: number;
  minRaise: number;
  effectiveMaxBet: number;
  onAction: (action:
    | { kind: "check" | "call" | "fold" | "allin" }
    | { kind: "raise"; amount: number }) => void;
};

export function BetPanel({
  disabled,
  disabledReason,
  myChips,
  myCurrentBet,
  currentMaxBet,
  minRaise,
  effectiveMaxBet,
  onAction,
}: Props) {
  const toCall = Math.max(0, currentMaxBet - myCurrentBet);
  const canCheck = !disabled && toCall === 0;
  const canCall = !disabled && toCall > 0 && myChips > 0;
  const canRaise = !disabled && myChips > minRaise && currentMaxBet + minRaise <= effectiveMaxBet;
  const canAllin = !disabled && myChips > 0;

  const maxRaiseDelta = Math.max(minRaise, effectiveMaxBet - currentMaxBet);
  const [raise, setRaise] = useState<number>(minRaise);

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/60 p-3">
      {disabled && disabledReason && (
        <div className="mb-2 rounded bg-white/5 px-2 py-1 text-[11px] text-zinc-400">
          {disabledReason}
        </div>
      )}
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
        <span>내 칩 <span className="font-mono text-zinc-200">{myChips}</span></span>
        <span>이번 베팅 <span className="font-mono text-zinc-200">{myCurrentBet}</span></span>
        <span>콜 필요 <span className="font-mono text-zinc-200">{toCall}</span></span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={!canCheck}
          onClick={() => onAction({ kind: "check" })}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            canCheck
              ? "bg-zinc-200 text-black hover:bg-white"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          체크
        </button>
        <button
          type="button"
          disabled={!canCall}
          onClick={() => onAction({ kind: "call" })}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            canCall
              ? "bg-cyan-500 text-black hover:bg-cyan-400"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          콜 {toCall > 0 && `(${toCall})`}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onAction({ kind: "fold" })}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            !disabled
              ? "bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          폴드
        </button>
        <button
          type="button"
          disabled={!canAllin}
          onClick={() => onAction({ kind: "allin" })}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            canAllin
              ? "bg-rose-500 text-white hover:bg-rose-400"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          올인
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          레이즈
          <input
            type="number"
            inputMode="numeric"
            min={minRaise}
            max={maxRaiseDelta}
            step={1}
            value={raise}
            disabled={!canRaise}
            onChange={(e) => {
              // 타이핑 중엔 clamp 하지 않고 숫자만 받음 (51, 55 같은 임의 값 허용).
              const raw = Math.floor(Number(e.target.value) || 0);
              setRaise(Math.max(0, Math.min(maxRaiseDelta, raw)));
            }}
            onBlur={() => {
              // 포커스 벗어날 때만 minRaise 미만이면 올려줌.
              setRaise((v) => Math.max(minRaise, Math.min(maxRaiseDelta, v)));
            }}
            className="w-24 rounded border border-white/10 bg-black/40 px-2 py-1 font-mono text-sm text-zinc-100 disabled:opacity-50"
          />
        </label>
        {/* 빠른 설정 버튼 */}
        <div className="flex gap-1">
          {[minRaise, minRaise * 2, Math.floor(maxRaiseDelta / 2), maxRaiseDelta].map((v, i) => {
            const label =
              i === 0
                ? `MIN`
                : i === 3
                  ? `MAX`
                  : i === 2
                    ? `½`
                    : `×2`;
            const valid = v >= minRaise && v <= maxRaiseDelta;
            return (
              <button
                key={`qr-${i}-${v}`}
                type="button"
                onClick={() => setRaise(v)}
                disabled={!canRaise || !valid}
                className="rounded border border-white/10 bg-white/5 px-1.5 py-1 text-[10px] text-zinc-300 hover:bg-white/10 disabled:opacity-40"
              >
                {label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          disabled={!canRaise || raise < minRaise || raise > maxRaiseDelta}
          onClick={() => onAction({ kind: "raise", amount: raise })}
          className={`ml-auto rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            canRaise && raise >= minRaise && raise <= maxRaiseDelta
              ? "bg-amber-500 text-black hover:bg-amber-400"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          레이즈 +{raise}
        </button>
      </div>
      <p className="mt-1 text-[10px] text-zinc-500">
        최소 {minRaise} · 최대 {maxRaiseDelta} · 1 단위로 자유 입력
      </p>
    </div>
  );
}
