"use client";

type Props = {
  /** 1~10. undefined면 뒷면. */
  value?: number;
  size?: "sm" | "md" | "lg";
  highlighted?: boolean;
  dim?: boolean;
};

const SIZE_CLS: Record<NonNullable<Props["size"]>, { w: string; h: string; text: string }> = {
  sm: { w: "w-10", h: "h-14", text: "text-lg" },
  md: { w: "w-14", h: "h-20", text: "text-2xl" },
  lg: { w: "w-16", h: "h-24", text: "text-3xl" },
};

export function PlayCard({ value, size = "md", highlighted, dim }: Props) {
  const s = SIZE_CLS[size];
  const back = value === undefined;
  return (
    <div
      className={`relative ${s.w} ${s.h} rounded-lg border shadow-md transition ${
        back
          ? "border-indigo-900/50 bg-gradient-to-br from-indigo-900 to-slate-950"
          : "border-zinc-200/20 bg-gradient-to-br from-zinc-100 to-zinc-300"
      } ${highlighted ? "ring-2 ring-amber-300" : ""} ${dim ? "opacity-40" : ""}`}
    >
      {back ? (
        <div className="absolute inset-1 rounded-md border border-indigo-700/40 bg-indigo-900/40" />
      ) : (
        <div className={`flex h-full w-full items-center justify-center font-bold text-zinc-900 ${s.text}`}>
          {value}
        </div>
      )}
    </div>
  );
}
