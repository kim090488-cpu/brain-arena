"use client";

import { PixelGrid } from "./PixelGrid";

type Card = { id: number; mask: ReadonlyArray<number> };

type Props = {
  cards: ReadonlyArray<Card>;
  selectedIds: ReadonlySet<number>;
  disabled: boolean;
  onToggle: (id: number) => void;
};

/**
 * 15장 카드 그리드. 모바일 3열, 데스크톱 5열. 선택 상태 강조.
 */
export function CardGrid({ cards, selectedIds, disabled, onToggle }: Props) {
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
      {cards.map((card) => {
        const selected = selectedIds.has(card.id);
        return (
          <button
            key={card.id}
            type="button"
            onClick={() => onToggle(card.id)}
            disabled={disabled}
            className={`relative flex flex-col items-center gap-1 rounded-lg border p-2 transition ${
              selected
                ? "border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/60"
                : "border-white/10 bg-zinc-900/40 hover:border-white/20"
            } ${disabled ? "opacity-40" : "active:scale-95"}`}
          >
            <span className="text-[10px] font-mono tracking-widest text-zinc-400">
              #{card.id + 1}
            </span>
            <div className="scale-75 sm:scale-90 lg:scale-100">
              <PixelGrid
                mask={card.mask}
                cellSize={10}
                gap={1}
                onColor={selected ? "bg-emerald-300" : "bg-zinc-300"}
                offColor="bg-black/50"
              />
            </div>
          </button>
        );
      })}
    </div>
  );
}
