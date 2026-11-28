"use client";

export type ActionMode = "idle" | "investigate" | "exchange_a" | "exchange_b";

type Props = {
  disabled: boolean;
  disabledReason?: string;
  credits: number;
  investigationCost: number;
  rotationCost: number;
  bulletExchangeCost: number;
  mode: ActionMode;
  onSetMode: (mode: ActionMode) => void;
  onRotate: () => void;
  onEndAction: () => void;
};

export function ActionPanel({
  disabled,
  disabledReason,
  credits,
  investigationCost,
  rotationCost,
  bulletExchangeCost,
  mode,
  onSetMode,
  onRotate,
  onEndAction,
}: Props) {
  const canInvestigate = !disabled && credits >= investigationCost;
  const canRotate = !disabled && credits >= rotationCost;
  const canExchange = !disabled && credits >= bulletExchangeCost;

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/60 p-3">
      {disabled && disabledReason && (
        <div className="mb-2 rounded bg-white/5 px-2 py-1 text-[11px] text-zinc-400">
          {disabledReason}
        </div>
      )}
      <div className="mb-2 text-[11px] text-zinc-500">
        크레딧 <span className="font-mono text-zinc-200">{credits}</span>
        {mode !== "idle" && (
          <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-200">
            {mode === "investigate"
              ? "조사할 칸을 클릭"
              : mode === "exchange_a"
                ? "첫 칸을 클릭"
                : "두 번째 칸을 클릭"}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={!canInvestigate}
          onClick={() => onSetMode(mode === "investigate" ? "idle" : "investigate")}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            !canInvestigate
              ? "cursor-not-allowed bg-white/5 text-zinc-500"
              : mode === "investigate"
                ? "bg-amber-400 text-black"
                : "bg-cyan-500 text-black hover:bg-cyan-400"
          }`}
        >
          조사 {investigationCost}
        </button>
        <button
          type="button"
          disabled={!canRotate}
          onClick={onRotate}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            canRotate
              ? "bg-zinc-200 text-black hover:bg-white"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          회전 {rotationCost}
        </button>
        <button
          type="button"
          disabled={!canExchange}
          onClick={() => onSetMode(mode === "exchange_a" || mode === "exchange_b" ? "idle" : "exchange_a")}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            !canExchange
              ? "cursor-not-allowed bg-white/5 text-zinc-500"
              : mode === "exchange_a" || mode === "exchange_b"
                ? "bg-amber-400 text-black"
                : "bg-purple-500 text-white hover:bg-purple-400"
          }`}
        >
          교환 {bulletExchangeCost}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onEndAction}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold transition ${
            !disabled
              ? "bg-rose-500 text-white hover:bg-rose-400"
              : "cursor-not-allowed bg-white/5 text-zinc-500"
          }`}
        >
          완료 (방아쇠로)
        </button>
      </div>
    </div>
  );
}
