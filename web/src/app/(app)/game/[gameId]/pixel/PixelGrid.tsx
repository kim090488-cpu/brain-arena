"use client";

import { GRID_COLS, GRID_ROWS, maskHas } from "./digits";

type Props = {
  mask: ReadonlyArray<number>;
  cellSize?: number; // px
  gap?: number; // px
  onColor?: string; // tailwind color class, e.g. "bg-emerald-400"
  offColor?: string;
  rounded?: boolean;
};

/**
 * 5×7 픽셀 비트마스크를 격자 div로 렌더.
 * mask가 빈 배열이면 전부 off 상태(= 비공개 목표).
 */
export function PixelGrid({
  mask,
  cellSize = 14,
  gap = 2,
  onColor = "bg-emerald-400",
  offColor = "bg-zinc-800",
  rounded = true,
}: Props) {
  const cells = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const i = r * GRID_COLS + c;
      const on = maskHas(mask, i);
      cells.push(
        <div
          key={i}
          className={`${on ? onColor : offColor} ${rounded ? "rounded-[2px]" : ""}`}
          style={{ width: cellSize, height: cellSize }}
        />,
      );
    }
  }
  return (
    <div
      className="inline-grid"
      style={{
        gridTemplateColumns: `repeat(${GRID_COLS}, ${cellSize}px)`,
        gap: `${gap}px`,
      }}
    >
      {cells}
    </div>
  );
}
