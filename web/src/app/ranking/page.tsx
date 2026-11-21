import { connection } from "next/server";
import Link from "next/link";
import { getCurrentUser } from "@/lib/supabase/user";
import { createClient } from "@/lib/supabase/server";
import { AppHeader } from "@/components/AppHeader";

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

export default async function RankingPage() {
  await connection();
  const current = await getCurrentUser();
  const supabase = await createClient();

  const { data: rows } = await supabase
    .from("ranking_by_points")
    .select(
      "user_id, username, level, total_points, games_played, wins, losses, win_rate",
    )
    .limit(100);

  const list = (rows ?? []) as RankingRow[];
  const myRow = current ? list.find((r) => r.user_id === current.user.id) : undefined;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current?.profile} email={current?.user.email} />

      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-cyan-400/80">Platform Ranking</p>
            <h1 className="mt-1 text-2xl font-semibold text-zinc-50">종합 랭킹</h1>
            <p className="mt-1 text-sm text-zinc-400">
              모든 게임 누적 포인트 기준 Top 100
            </p>
          </div>
          <Link
            href="/lobby"
            className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5"
          >
            로비로
          </Link>
        </div>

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
