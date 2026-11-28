"use client";

type Props = {
  title: string;
  cards: ReadonlyArray<number>;
  selectedIndices?: ReadonlySet<number>;
  disabled?: boolean;
  onToggle?: (idx: number) => void;
  highlight?: "me" | "opp";
};

/**
 * 카드 덱 표시. "me"면 클릭 가능 선택, "opp"면 공개 표시만.
 * cards는 1~6 숫자 배열 (손패).
 */
export function CardDeck({ title, cards, selectedIndices, disabled, onToggle, highlight = "me" }: Props) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs uppercase tracking-widest text-zinc-400">{title}</span>
        <span className="font-mono text-xs text-zinc-500">{cards.length}장</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {cards.map((n, i) => {
          const selected = selectedIndices?.has(i);
          const base =
            "flex h-14 w-10 items-center justify-center rounded-md text-xl font-bold transition";
          const theme =
            highlight === "me"
              ? selected
                ? "bg-cyan-400 text-black ring-4 ring-cyan-200/60 -translate-y-1"
                : "bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
              : "bg-orange-500/20 text-orange-200 cursor-default";
          const disabledCls = disabled || !onToggle ? "opacity-70 cursor-default" : "cursor-pointer";
          return (
            <button
              key={i}
              type="button"
              disabled={disabled || !onToggle}
              onClick={() => onToggle?.(i)}
              className={`${base} ${theme} ${disabledCls}`}
            >
              {n}
            </button>
          );
        })}
        {cards.length === 0 && (
          <span className="text-xs text-zinc-500">모두 소모</span>
        )}
      </div>
    </div>
  );
}
