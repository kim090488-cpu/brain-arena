"use client";

import { useMemo } from "react";
import { validateFormula } from "@/lib/formula/validator";

type Props = {
  value: string;
  onChange: (v: string) => void;
  allowedNumbers: number[];
  useAllFour: boolean;
  disabled: boolean;
  onSubmit: () => void;
  wrongLockMs?: number;
};

const SYMS: Array<{ label: string; insert: string }> = [
  { label: "+", insert: "+" },
  { label: "−", insert: "-" },
  { label: "×", insert: "×" },
  { label: "÷", insert: "÷" },
  { label: "^", insert: "^" },
  { label: "√", insert: "√" },
  { label: "(", insert: "(" },
  { label: ")", insert: ")" },
  { label: "!", insert: "!" },
];

export function FormulaInput({
  value,
  onChange,
  allowedNumbers,
  useAllFour,
  disabled,
  onSubmit,
  wrongLockMs = 0,
}: Props) {
  const preview = useMemo(() => {
    if (!value.trim()) return { ok: false as const, label: "" };
    const r = validateFormula(value, { allowedNumbers, requireAllNumbersUsed: useAllFour });
    if (r.ok) return { ok: true as const, label: r.value.toString() };
    return { ok: false as const, label: r.reason };
  }, [value, allowedNumbers, useAllFour]);

  const append = (s: string) => {
    if (disabled) return;
    onChange(value + s);
  };
  const backspace = () => {
    if (disabled) return;
    onChange(value.slice(0, -1));
  };
  const clear = () => {
    if (disabled) return;
    onChange("");
  };

  const locked = wrongLockMs > 0;

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="mb-2 flex items-center gap-2">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          placeholder="수식 입력 (키보드 또는 아래 버튼)"
          className="flex-1 rounded-md border border-white/10 bg-black/40 px-3 py-2 font-mono text-base text-zinc-50 outline-none focus:border-cyan-400 disabled:opacity-50"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
        <button
          type="button"
          onClick={clear}
          disabled={disabled}
          className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300 transition hover:bg-white/5 disabled:opacity-40"
        >
          지움
        </button>
      </div>

      <div className="mb-2 text-xs">
        {locked ? (
          <span className="text-rose-300">오답 잠금: {(wrongLockMs / 1000).toFixed(1)}s</span>
        ) : preview.label ? (
          preview.ok ? (
            <span className="text-emerald-300">= {preview.label}</span>
          ) : (
            <span className="text-amber-300">{preview.label}</span>
          )
        ) : (
          <span className="text-zinc-500">현재 라운드 숫자만 사용. 결과가 타깃 숫자와 같아야 합니다.</span>
        )}
      </div>

      <div className="mb-2 flex flex-wrap gap-1.5">
        {allowedNumbers.map((n, i) => (
          <button
            key={`num-${i}`}
            type="button"
            onClick={() => append(String(n))}
            disabled={disabled}
            className="h-10 min-w-10 rounded-md bg-emerald-500/20 px-3 font-bold text-emerald-200 transition hover:bg-emerald-500/30 active:scale-95 disabled:opacity-40"
          >
            {n}
          </button>
        ))}
      </div>

      <div className="mb-2 flex flex-wrap gap-1.5">
        {SYMS.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => append(s.insert)}
            disabled={disabled}
            className="h-10 min-w-10 rounded-md bg-white/10 px-3 font-bold text-zinc-100 transition hover:bg-white/20 active:scale-95 disabled:opacity-40"
          >
            {s.label}
          </button>
        ))}
        <button
          type="button"
          onClick={backspace}
          disabled={disabled}
          className="h-10 min-w-10 rounded-md bg-zinc-700 px-3 font-bold text-zinc-100 transition hover:bg-zinc-600 disabled:opacity-40"
        >
          ⌫
        </button>
      </div>

      <button
        type="button"
        onClick={onSubmit}
        disabled={disabled || !preview.ok || locked}
        className={`w-full rounded-md py-2 font-bold transition ${
          !disabled && preview.ok && !locked
            ? "bg-emerald-500 text-black hover:bg-emerald-400 active:scale-95"
            : "bg-white/5 text-zinc-600"
        }`}
      >
        제출
      </button>
    </div>
  );
}
