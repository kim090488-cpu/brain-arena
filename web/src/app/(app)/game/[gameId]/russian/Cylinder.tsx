"use client";

import { SlotKnowledge } from "./logic";

type Props = {
  slots: number;
  pointer: number;
  /** slot → "bullet" | "empty" | "unknown" (unknown은 표시 안 함) */
  knowledge: SlotKnowledge[];
  /** 현재 slot-pick 모드가 활성인 slot들(투명 하이라이트). 빈 Set면 모두 표시만. */
  highlightedSlots?: Set<number>;
  /** exchange A 선택 후 임시 표시용 slot */
  pickedSlot?: number | null;
  onSlotClick?: (slot: number) => void;
};

const SIZE = 280;
const RADIUS = 110;
const SLOT_R = 24;
const CENTER = SIZE / 2;

export function Cylinder({
  slots,
  pointer,
  knowledge,
  highlightedSlots,
  pickedSlot,
  onSlotClick,
}: Props) {
  const positions = Array.from({ length: slots }).map((_, i) => {
    const angle = (i / slots) * 2 * Math.PI - Math.PI / 2;
    return {
      i,
      x: CENTER + RADIUS * Math.cos(angle),
      y: CENTER + RADIUS * Math.sin(angle),
    };
  });

  return (
    <div className="flex justify-center">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="h-auto w-full max-w-[min(72vw,320px)] select-none"
        role="img"
        aria-label="실린더"
      >
        {/* 중심 포인터 삼각형 */}
        <circle cx={CENTER} cy={CENTER} r={RADIUS - SLOT_R - 6} fill="none" stroke="#3f3f46" strokeDasharray="4 4" strokeWidth={1} />
        {/* 포인터 방향 표시 */}
        {(() => {
          const angle = (pointer / slots) * 2 * Math.PI - Math.PI / 2;
          const x = CENTER + (RADIUS - SLOT_R - 10) * Math.cos(angle);
          const y = CENTER + (RADIUS - SLOT_R - 10) * Math.sin(angle);
          return (
            <g>
              <line
                x1={CENTER}
                y1={CENTER}
                x2={x}
                y2={y}
                stroke="#f59e0b"
                strokeWidth={2.5}
                strokeLinecap="round"
              />
              <circle cx={x} cy={y} r={4} fill="#f59e0b" />
            </g>
          );
        })()}

        {/* slot들 */}
        {positions.map(({ i, x, y }) => {
          const kn = knowledge[i] ?? "unknown";
          const isPointer = i === pointer;
          const isHighlighted = highlightedSlots?.has(i) ?? false;
          const isPicked = pickedSlot === i;
          const clickable = !!onSlotClick && isHighlighted;
          const fill =
            kn === "bullet" ? "#ef4444" : kn === "empty" ? "#1f2937" : "#2a2a35";
          const stroke = isPicked
            ? "#22d3ee"
            : isPointer
              ? "#f59e0b"
              : isHighlighted
                ? "#fcd34d"
                : "#3f3f46";
          const strokeWidth = isPointer || isPicked || isHighlighted ? 3 : 1.5;
          return (
            <g key={i}>
              <circle
                cx={x}
                cy={y}
                r={SLOT_R}
                fill={fill}
                stroke={stroke}
                strokeWidth={strokeWidth}
                onClick={clickable ? () => onSlotClick?.(i) : undefined}
                style={{ cursor: clickable ? "pointer" : "default" }}
              />
              <text
                x={x}
                y={y + 4}
                textAnchor="middle"
                className="pointer-events-none"
                fill={kn === "empty" ? "#9ca3af" : kn === "bullet" ? "#fecaca" : "#6b7280"}
                fontSize={12}
                fontWeight={700}
              >
                {kn === "bullet" ? "●" : kn === "empty" ? "○" : `${i + 1}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
