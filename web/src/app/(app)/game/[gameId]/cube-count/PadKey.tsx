"use client";

type Props = {
  label: string | number;
  variant?: "digit" | "back" | "submit";
  disabled?: boolean;
  onClick: () => void;
};

export function PadKey({ label, variant = "digit", disabled, onClick }: Props) {
  const base = "h-14 rounded-lg text-xl font-bold transition active:scale-95";
  const theme =
    variant === "submit"
      ? disabled
        ? "bg-white/5 text-zinc-700"
        : "bg-emerald-500 text-black hover:bg-emerald-400"
      : variant === "back"
        ? disabled
          ? "bg-white/5 text-zinc-700"
          : "bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
        : disabled
          ? "bg-white/5 text-zinc-700"
          : "bg-white/10 text-zinc-100 hover:bg-white/20";
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={`${base} ${theme}`}>
      {label}
    </button>
  );
}
