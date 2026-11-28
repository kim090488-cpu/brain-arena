export const PLAYER_ACCENT: Array<{ bg: string; ring: string; text: string; piece: string }> = [
  { bg: "bg-cyan-500/10", ring: "ring-cyan-400/60", text: "text-cyan-300", piece: "#22d3ee" },
  { bg: "bg-rose-500/10", ring: "ring-rose-400/60", text: "text-rose-300", piece: "#fb7185" },
  { bg: "bg-amber-500/10", ring: "ring-amber-400/60", text: "text-amber-300", piece: "#fbbf24" },
  { bg: "bg-emerald-500/10", ring: "ring-emerald-400/60", text: "text-emerald-300", piece: "#34d399" },
  { bg: "bg-purple-500/10", ring: "ring-purple-400/60", text: "text-purple-300", piece: "#c084fc" },
  { bg: "bg-pink-500/10", ring: "ring-pink-400/60", text: "text-pink-300", piece: "#f472b6" },
];

export type SlotKnowledge = "unknown" | "bullet" | "empty";
