import { connection } from "next/server";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";
import { GAME_LABEL } from "@/lib/games";

export const instant = false;

type Row = {
  id: string;
  name: string;
  status: string;
  max_participants: number;
  current_round: number;
  round_game_types: string[];
  created_at: string;
  host: { username: string | null } | null;
  participants_count: { count: number }[];
};

const STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  recruiting: { label: "모집 중", cls: "bg-cyan-500/20 text-cyan-300" },
  running: { label: "진행 중", cls: "bg-amber-500/20 text-amber-300" },
  ended: { label: "종료", cls: "bg-zinc-500/20 text-zinc-300" },
  abandoned: { label: "폐기", cls: "bg-red-500/20 text-red-300" },
};

export default async function TournamentsPage() {
  await connection();
  const current = await getCurrentUser();
  const supabase = await createClient();

  const { data } = await supabase
    .from("tournaments")
    .select(
      `id, name, status, max_participants, current_round, round_game_types, created_at,
       host:profiles!tournaments_host_id_fkey(username),
       participants_count:tournament_participants(count)`,
    )
    .order("created_at", { ascending: false })
    .limit(50);

  const rows = (data as unknown as Row[] | null) ?? [];

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current?.profile} email={current?.user.email} />

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-cyan-400/80">Tournament</p>
            <h1 className="mt-1 text-2xl font-semibold text-zinc-50">대회</h1>
            <p className="mt-1 text-sm text-zinc-400">
              여러 라운드를 거쳐 꼴찌가 탈락하는 서바이벌 포맷
            </p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/tournaments"
              className="rounded-md border border-white/10 px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/5"
            >
              새로고침
            </Link>
            <Link
              href="/tournaments/new"
              className="rounded-md bg-cyan-500 px-4 py-2 text-sm font-semibold text-black transition hover:bg-cyan-400"
            >
              + 대회 열기
            </Link>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 py-16 text-center">
            <p className="text-zinc-400">열린 대회가 없습니다.</p>
            <p className="mt-1 text-sm text-zinc-500">
              첫 대회를 만들어 보세요 →{" "}
              <Link href="/tournaments/new" className="text-cyan-400 hover:underline">
                대회 열기
              </Link>
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {rows.map((t) => {
              const count = t.participants_count?.[0]?.count ?? 0;
              const st = STATUS_LABEL[t.status] ?? { label: t.status, cls: "bg-white/5 text-zinc-300" };
              const gameNames = t.round_game_types
                .map((g) => GAME_LABEL[g as keyof typeof GAME_LABEL] ?? g)
                .join(" → ");
              return (
                <li
                  key={t.id}
                  className="group rounded-xl border border-white/10 bg-zinc-900/40 p-4 transition hover:border-cyan-400/50"
                >
                  <Link href={`/tournaments/${t.id}`} className="flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="line-clamp-1 text-base font-semibold text-zinc-50">
                        {t.name}
                      </h3>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}
                      >
                        {st.label}
                      </span>
                    </div>
                    <div className="text-xs text-zinc-400">
                      참가 {count} / {t.max_participants}
                      {t.status === "running" && (
                        <>
                          {" · "}R{t.current_round}/{t.round_game_types.length}
                        </>
                      )}
                    </div>
                    <div className="line-clamp-2 text-xs text-zinc-500">{gameNames}</div>
                    <div className="text-[10px] text-zinc-500">
                      호스트: {t.host?.username ?? "—"}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
