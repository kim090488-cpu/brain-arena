import Link from "next/link";

export type RankingFilter =
  | "all"
  | "baffle_v1"
  | "wallgo_v1"
  | "sniper_v1"
  | "russian_v1"
  | "cubecount_v1"
  | "pixel_v1"
  | "blackwhite_v1"
  | "archery_v1"
  | "point_omok_v1"
  | "unknown_v1"
  | "tower_equation_v1";

const TABS: Array<{ key: RankingFilter; label: string }> = [
  { key: "all", label: "종합" },
  { key: "baffle_v1", label: "배틀주식" },
  { key: "wallgo_v1", label: "벽바둑" },
  { key: "sniper_v1", label: "스나이퍼 홀덤" },
  { key: "russian_v1", label: "러시안 룰렛" },
  { key: "cubecount_v1", label: "큐브 세기" },
  { key: "pixel_v1", label: "픽셀 넘버" },
  { key: "blackwhite_v1", label: "흑과 백" },
  { key: "archery_v1", label: "수식 양궁" },
  { key: "point_omok_v1", label: "포인트 오목" },
  { key: "unknown_v1", label: "언노운" },
  { key: "tower_equation_v1", label: "수식 타워" },
];

export function RankingTabs({ current }: { current: RankingFilter }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1.5">
      {TABS.map((t) => {
        const active = t.key === current;
        const href = t.key === "all" ? "/ranking" : `/ranking?game=${t.key}`;
        return (
          <Link
            key={t.key}
            href={href}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              active
                ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                : "border-white/10 bg-zinc-900/40 text-zinc-300 hover:border-white/20"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
