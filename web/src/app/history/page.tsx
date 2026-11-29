import { connection } from "next/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/supabase/user";
import { createClient } from "@/lib/supabase/server";
import { AppHeader } from "@/components/AppHeader";

export const instant = false;

type Row = {
  rank: number;
  final_score: number;
  points_awarded: number;
  session: {
    id: string;
    started_at: string;
    ended_at: string | null;
    game_type: string;
    player_order: string[];
    winner_id: string | null;
  } | null;
};

const GAME_TYPE_LABEL: Record<string, string> = {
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

export default async function HistoryPage() {
  await connection();
  const current = await getCurrentUser();
  if (!current) redirect("/auth/login");

  const supabase = await createClient();
  const { data } = await supabase
    .from("game_session_results")
    .select(
      `rank, final_score, points_awarded,
       session:game_sessions!session_id(id, started_at, ended_at, game_type, player_order, winner_id)`,
    )
    .eq("user_id", current.user.id)
    .limit(60);

  const rows = ((data ?? []) as unknown as Row[])
    .filter((r) => r.session?.ended_at)
    .sort((a, b) => {
      const ta = new Date(a.session!.ended_at!).getTime();
      const tb = new Date(b.session!.ended_at!).getTime();
      return tb - ta;
    })
    .slice(0, 30);

  const totalGames = rows.length;
  const wins = rows.filter((r) => r.rank === 1).length;
  const totalPoints = rows.reduce((sum, r) => sum + (r.points_awarded ?? 0), 0);
  const winRate = totalGames === 0 ? 0 : Math.round((wins / totalGames) * 1000) / 10;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current.profile} email={current.user.email} />

      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-cyan-400/80">My History</p>
            <h1 className="mt-1 text-2xl font-semibold text-zinc-50">내 전적</h1>
            <p className="mt-1 text-sm text-zinc-400">최근 {totalGames}게임</p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/ranking"
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5"
            >
              랭킹
            </Link>
            <Link
              href="/lobby"
              className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5"
            >
              로비
            </Link>
          </div>
        </div>

        {/* 상단 요약 */}
        <div className="mb-5 grid grid-cols-3 gap-3 text-center">
          <SummaryTile label="최근 30게임" value={`${totalGames}`} />
          <SummaryTile label="1위" value={`${wins}회 · ${winRate}%`} />
          <SummaryTile label="적립 포인트" value={totalPoints.toLocaleString()} />
        </div>

        {rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-10 text-center text-sm text-zinc-500">
            아직 완료한 게임이 없습니다.
            <div className="mt-3">
              <Link
                href="/lobby"
                className="rounded-md bg-cyan-500 px-4 py-2 text-xs font-semibold text-black hover:bg-cyan-400"
              >
                첫 게임 시작
              </Link>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-white/10 bg-zinc-900/40">
            <table className="w-full text-sm">
              <thead className="bg-white/5 text-xs uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-3 py-2.5 text-left">일시</th>
                  <th className="px-3 py-2.5 text-left">게임</th>
                  <th className="px-3 py-2.5 text-right">인원</th>
                  <th className="px-3 py-2.5 text-right">등수</th>
                  <th className="px-3 py-2.5 text-right">최종 점수</th>
                  <th className="px-3 py-2.5 text-right">포인트</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => {
                  const s = r.session!;
                  const isWin = r.rank === 1;
                  const playerCount = (s.player_order ?? []).length;
                  const dt = new Date(s.ended_at!);
                  return (
                    <tr key={s.id + "-" + idx} className="border-t border-white/5 text-zinc-200">
                      <td className="px-3 py-2 text-xs text-zinc-400">
                        {dt.toLocaleDateString("ko-KR", {
                          month: "2-digit",
                          day: "2-digit",
                        })}{" "}
                        {dt.toLocaleTimeString("ko-KR", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <span className="rounded bg-white/5 px-1.5 py-0.5 text-zinc-300">
                          {GAME_TYPE_LABEL[s.game_type] ?? s.game_type}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs text-zinc-400">
                        {playerCount}명
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono font-semibold ${
                          isWin ? "text-amber-300" : "text-zinc-200"
                        }`}
                      >
                        {isWin ? "🏆 1" : r.rank}위
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-zinc-100">
                        {r.final_score.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-amber-300">
                        +{r.points_awarded}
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

function SummaryTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="text-[10px] uppercase tracking-widest text-zinc-500">{label}</div>
      <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">{value}</div>
    </div>
  );
}
