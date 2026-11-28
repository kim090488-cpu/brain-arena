"use client";

export const RING_SIZES: ReadonlyArray<number> = [12, 10, 8, 6, 4];
export const RING_COLORS = ["#f8fafc", "#18181b", "#2563eb", "#dc2626", "#eab308"] as const;
export const RING_LABEL_COLORS = ["#18181b", "#f8fafc", "#f8fafc", "#f8fafc", "#18181b"] as const;
export const RING_RADII = [100, 80, 60, 40, 22] as const; // 각 링 외곽 반지름
export const RING_INNER_R = 0;

export type CellView = {
  ring: number;
  index: number;
  value: number;
  owner: "" | "a" | "b";
  formula: string;
  bonus: boolean;
};

type Props = {
  cells: CellView[];
  mySide: "a" | "b";
  selected: { ring: number; index: number } | null;
  teammateAiming: { ring: number; index: number } | null;
  disabled: boolean;
  onSelect: (ring: number, index: number) => void;
};

/**
 * SVG 과녁 (5개 동심원 링, 각 링을 N칸으로 분할).
 * 바깥 → 중앙: white, black, blue, red, yellow.
 */
export function TargetBoard({
  cells,
  mySide,
  selected,
  teammateAiming,
  disabled,
  onSelect,
}: Props) {
  const SIZE = 220;
  const cx = SIZE / 2;
  const cy = SIZE / 2;

  const cellByRI = new Map<string, CellView>();
  for (const c of cells) cellByRI.set(`${c.ring}-${c.index}`, c);

  const paths: React.ReactNode[] = [];
  const centers: Array<{ ring: number; index: number; x: number; y: number; cell: CellView | undefined; outerR: number; innerR: number; fill: string }> = [];

  for (let r = 0; r < 5; r++) {
    const outerR = RING_RADII[r];
    const innerR = r === 4 ? RING_INNER_R : RING_RADII[r + 1];
    const n = RING_SIZES[r];
    for (let i = 0; i < n; i++) {
      const cell = cellByRI.get(`${r}-${i}`);
      const a0 = (i / n) * 2 * Math.PI - Math.PI / 2;
      const a1 = ((i + 1) / n) * 2 * Math.PI - Math.PI / 2;

      const p1 = polarToXY(cx, cy, outerR, a0);
      const p2 = polarToXY(cx, cy, outerR, a1);
      const p3 = polarToXY(cx, cy, innerR, a1);
      const p4 = polarToXY(cx, cy, innerR, a0);

      const largeArc = a1 - a0 > Math.PI ? 1 : 0;
      const d = [
        `M ${p1.x} ${p1.y}`,
        `A ${outerR} ${outerR} 0 ${largeArc} 1 ${p2.x} ${p2.y}`,
        `L ${p3.x} ${p3.y}`,
        innerR > 0
          ? `A ${innerR} ${innerR} 0 ${largeArc} 0 ${p4.x} ${p4.y}`
          : `L ${p4.x} ${p4.y}`,
        "Z",
      ].join(" ");

      const owned = cell?.owner === "a" || cell?.owner === "b";
      const fillBase = RING_COLORS[r];
      const fill =
        owned
          ? cell!.owner === mySide
            ? "#10b981" // 내 팀 (초록)
            : "#f97316" // 상대 팀 (주황)
          : fillBase;
      const isSelected =
        selected && selected.ring === r && selected.index === i;
      const isAim =
        teammateAiming && teammateAiming.ring === r && teammateAiming.index === i;

      paths.push(
        <path
          key={`cell-${r}-${i}`}
          d={d}
          fill={fill}
          stroke={isSelected ? "#06b6d4" : cell?.bonus ? "#fbbf24" : "#000"}
          strokeWidth={isSelected ? 2 : cell?.bonus ? 1.5 : 0.5}
          style={{ cursor: disabled ? "default" : "pointer", opacity: disabled && !owned ? 0.85 : 1 }}
          onClick={() => !disabled && !owned && onSelect(r, i)}
        >
          {cell?.formula && <title>{cell.formula}</title>}
        </path>,
      );
      if (isAim && !isSelected) {
        paths.push(
          <path
            key={`aim-${r}-${i}`}
            d={d}
            fill="none"
            stroke="#a78bfa"
            strokeWidth={1.5}
            strokeDasharray="2 2"
            pointerEvents="none"
          />,
        );
      }

      // 중심 좌표(숫자 표시용)
      const am = (a0 + a1) / 2;
      const rm = (outerR + Math.max(innerR, 6)) / 2;
      const center = polarToXY(cx, cy, rm, am);
      centers.push({ ring: r, index: i, x: center.x, y: center.y, cell, outerR, innerR, fill });
    }
  }

  return (
    <div className="flex w-full items-center justify-center">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="max-h-[70vh] w-full max-w-[520px]">
        {paths}
        {centers.map((c) => {
          const txtColor =
            c.cell?.owner === "a" || c.cell?.owner === "b" ? "#ffffff" : RING_LABEL_COLORS[c.ring];
          const fontSize = c.ring >= 3 ? 7 : 6;
          return (
            <text
              key={`t-${c.ring}-${c.index}`}
              x={c.x}
              y={c.y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={fontSize}
              fontWeight={700}
              fill={txtColor}
              style={{ pointerEvents: "none", userSelect: "none" }}
            >
              {c.cell?.value ?? "—"}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

function polarToXY(cx: number, cy: number, r: number, a: number) {
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}
