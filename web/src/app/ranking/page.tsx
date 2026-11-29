import { connection } from "next/server";
import Link from "next/link";
import { getCurrentUser } from "@/lib/supabase/user";
import { createClient } from "@/lib/supabase/server";
import { AppHeader } from "@/components/AppHeader";
import { RankingTabs, type RankingFilter } from "./RankingTabs";

export const instant = false;

type RankingRow = {
  user_id: string;
  username: string;
  level: number;
  total_points: number;
  games_played: number;
  wins: number;
  losses: number;
  win_rate: number;
};

type GameResultRow = {
  user_id: string;
  rank: number;
  points_awarded: number;
  user:
    | { username: string | null; level: number | null }
    | Array<{ username: string | null; level: number | null }>
    | null;
};

const VALID: ReadonlySet<string> = new Set([
  "all",
  "baffle_v1",
  "wallgo_v1",
  "sniper_v1",
  "russian_v1",
  "cubecount_v1",
  "pixel_v1",
  "blackwhite_v1",
  "archery_v1",
  "point_omok_v1",
  "unknown_v1",
  "tower_equation_v1",
]);

const GAME_LABEL: Record<string, string> = {
  baffle_v1: "배틀주식",
  wallgo_v1: "벽바둑",
  sniper_v1: "스나이퍼 홀덤",
  russian_v1: "러시안 룰렛",
  cubecount_v1: "큐브 세기",
  pixel_v1: "픽셀 넘버",
  blackwhite_v1: "흑과 백",
  archery_v1: "수식 양궁",
  point_omok_v1: "포인트 오목",
  unknown_v1: "언노운",
  tower_equation_v1: "수식 타워",
};

export default async function RankingPage(props: {
  searchParams: Promise<{ game?: string }>;
}) {
  await connection();
  const current = await getCurrentUser();
  const supabase = await createClient();

  const { game } = await props.searchParams;
  const filter: RankingFilter = (game && VALID.has(game) ? game : "all") as RankingFilter;
  const isAll = filter === "all";

  let list: RankingRow[] = [];

  if (isAll) {
    // 종합: profiles 뷰 재사용
    const { data } = await supabase
      .from("ranking_by_points")
      .select("user_id, username, level, total_points, games_played, wins, losses, win_rate")
      .limit(100);
    list = (data ?? []) as RankingRow[];
  } else {
    // 게임별: game_session_results를 game_sessions.game_type로 필터, user별 집계
    const { data } = await supabase
      .from("game_session_results")
      .select(
        `user_id, rank, points_awarded,
         session:game_sessions!inner(game_type, ended_at),
         user:profiles!game_session_results_user_id_fkey(username, level)`,
      )
      .eq("session.game_type", filter)
      .not("session.ended_at", "is", null)
      .limit(5000);
    const rows = (data as unknown as GameResultRow[] | null) ?? [];

    const agg = new Map<
      string,
      { username: string; level: number; points: number; games: number; wins: number; losses: number }
    >();
    for (const r of rows) {
      const u = Array.isArray(r.user) ? r.user[0] : r.user;
      const prev = agg.get(r.user_id) ?? {
        username: u?.username ?? "익명",
        level: u?.level ?? 1,
        points: 0,
        games: 0,
        wins: 0,
        losses: 0,
      };
      prev.points += r.points_awarded;
      prev.games += 1;
      if (r.rank === 1) prev.wins += 1;
      else prev.losses += 1;
      agg.set(r.user_id, prev);
    }
    list = [...agg.entries()]
      .map(([user_id, v]) => ({
        user_id,
        username: v.username,
        level: v.level,
        total_points: v.points,
        games_played: v.games,
        wins: v.wins,
        losses: v.losses,
        win_rate: v.games > 0 ? Math.round((v.wins / v.games) * 100) : 0,
      }))
      .sort((a, b) => b.total_points - a.total_points)
      .slice(0, 100);
  }

  const myRow = current ? list.find((r) => r.user_id === current.user.id) : undefined;
  const title = isAll ? "종합 랭킹" : `${GAME_LABEL[filter] ?? filter} 랭킹`;
  const subtitle = isAll
    ? "모든 게임 누적 포인트 기준 Top 100"
    : `${GAME_LABEL[filter] ?? filter} 게임 포인트 기준 Top 100`;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current?.profile} email={current?.user.email} />

      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-cyan-400/80">
              {isAll ? "Platform Ranking" : "Game Ranking"}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-zinc-50">{title}</h1>
            <p className="mt-1 text-sm text-zinc-400">{subtitle}</p>
          </div>
          <Link
            href="/lobby"
            className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5"
          >
            로비로
          </Link>
        </div>

        <RankingTabs current={filter} />

        {myRow && myRow.games_played > 0 && (
          <div className="mb-4 rounded-xl border border-cyan-400/40 bg-cyan-500/5 p-3 text-sm text-cyan-100">
            내 등수:{" "}
            <span className="font-mono text-lg font-semibold text-cyan-200">
              {list.indexOf(myRow) + 1}위
            </span>{" "}
            · 포인트{" "}
            <span className="font-mono text-cyan-200">
              {myRow.total_points.toLocaleString()}
            </span>{" "}
            · 승률{" "}
            <span className="font-mono text-cyan-200">{myRow.win_rate}%</span>
          </div>
        )}

        {list.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-8 text-center text-sm text-zinc-500">
            아직 플레이 기록이 없습니다.
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-white/10 bg-zinc-900/40">
            <table className="w-full text-sm">
              <thead className="bg-white/5 text-xs uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5 text-left">등수</th>
                  <th className="px-4 py-2.5 text-left">닉네임</th>
                  <th className="px-4 py-2.5 text-right">Lv</th>
                  <th className="px-4 py-2.5 text-right">포인트</th>
                  <th className="px-4 py-2.5 text-right">전적</th>
                  <th className="px-4 py-2.5 text-right">승률</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r, idx) => {
                  const isMe = current?.user.id === r.user_id;
                  const rank = idx + 1;
                  const rankClass =
                    rank === 1
                      ? "text-amber-300"
                      : rank === 2
                        ? "text-zinc-200"
                        : rank === 3
                          ? "text-orange-400"
                          : "text-zinc-500";
                  return (
                    <tr
                      key={r.user_id}
                      className={`border-t border-white/5 ${
                        isMe ? "bg-cyan-500/10 text-cyan-100" : "text-zinc-200"
                      }`}
                    >
                      <td className={`px-4 py-2 font-mono font-semibold ${rankClass}`}>
                        {rank === 1 ? "🏆 1" : rank === 2 ? "🥈 2" : rank === 3 ? "🥉 3" : rank}
                      </td>
                      <td className="px-4 py-2">
                        <span className="font-medium">{r.username}</span>
                        {isMe && (
                          <span className="ml-2 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                            나
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-zinc-400">
                        {r.level}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-zinc-100">
                        {r.total_points.toLocaleString()}
                      </td>
                      <td className="px-4 py-2 text-right text-xs text-zinc-500">
                        {r.games_played}전 {r.wins}승 {r.losses}패
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-zinc-300">
                        {r.win_rate}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
