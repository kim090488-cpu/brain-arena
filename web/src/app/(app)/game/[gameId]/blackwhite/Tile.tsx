"use client";

import { type ReactNode } from "react";

type Props = {
  number?: number;
  color?: "black" | "white";
  faceDown?: boolean;
  used?: boolean;
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  size?: "sm" | "md" | "lg";
};

/**
 * 흑과 백 타일.
 *   - 흑: 검정 바탕 + 흰 숫자
 *   - 백: 흰 바탕 + 검정 숫자
 *   - faceDown: 뒷면(색은 보이지만 숫자 가림) — 상대 타일 표시용
 */
export function Tile({
  number,
  color,
  faceDown,
  used,
  selected,
  disabled,
  onClick,
  size = "md",
}: Props) {
  const sizeCls =
    size === "sm"
      ? "h-10 w-7 text-sm"
      : size === "lg"
        ? "h-24 w-16 text-3xl"
        : "h-16 w-11 text-2xl";

  const faceCls = faceDown
    ? color === "black"
      ? "bg-black text-black"
      : color === "white"
        ? "bg-white text-white"
        : "bg-zinc-800 text-zinc-800"
    : color === "black"
      ? "bg-black text-white border border-white/20"
      : "bg-white text-black border border-black/30";

  const stateCls = used
    ? "opacity-30 saturate-50"
    : selected
      ? "ring-4 ring-cyan-400 -translate-y-1.5 shadow-lg shadow-cyan-500/40"
      : "hover:-translate-y-0.5";

  const interactive = onClick && !disabled && !used;

  const content: ReactNode = faceDown ? (
    <span className="pointer-events-none opacity-0">?</span>
  ) : (
    <span className="font-bold">{number}</span>
  );

  return (
    <button
      type="button"
      onClick={interactive ? onClick : undefined}
      disabled={!interactive}
      className={`relative flex ${sizeCls} items-center justify-center rounded-md transition-transform duration-150 active:scale-95 ${faceCls} ${stateCls} ${
        !interactive ? "cursor-default" : "cursor-pointer"
      }`}
    >
      {content}
    </button>
  );
}
