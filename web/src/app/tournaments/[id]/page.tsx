import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";
import { GAME_LABEL } from "@/lib/games";
import { TournamentActions } from "./TournamentActions";
import { RealtimeSync } from "./RealtimeSync";

export const instant = false;

type Params = Promise<{ id: string }>;

type Tournament = {
  id: string;
  host_id: string;
  name: string;
  status: string;
  max_participants: number;
  round_game_types: string[];
  current_round: number;
  elimination_per_round: number;
  winner_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  host: { username: string | null } | null;
  winner: { username: string | null } | null;
};
type Participant = {
  user_id: string;
  status: string;
  eliminated_round: number | null;
  cumulative_points: number;
  user: { username: string | null } | null;
};
type RoundRow = {
  id: string;
  round_index: number;
  game_type: string;
  status: string;
  phase: "main" | "deathmatch";
  bye_user_ids: string[] | null;
  sessions: Array<{
    game_session_id: string;
    group_index: number;
    session: { ended_at: string | null } | null;
  }>;
};

const STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  recruiting: { label: "모집 중", cls: "bg-cyan-500/20 text-cyan-300" },
  running: { label: "진행 중", cls: "bg-amber-500/20 text-amber-300" },
  ended: { label: "종료", cls: "bg-zinc-500/20 text-zinc-300" },
  abandoned: { label: "폐기", cls: "bg-red-500/20 text-red-300" },
};

export default async function TournamentDetailPage(props: { params: Params }) {
  await connection();
  const current = await getCurrentUser();
  if (!current) redirect("/auth/login");
  const { id } = await props.params;

  const supabase = await createClient();
  const { data: tRaw } = await supabase
    .from("tournaments")
    .select(
      `id, host_id, name, status, max_participants, round_game_types, current_round,
       elimination_per_round, winner_id, started_at, ended_at,
       host:profiles!tournaments_host_id_fkey(username),
       winner:profiles!tournaments_winner_id_fkey(username)`,
    )
    .eq("id", id)
    .maybeSingle();
  if (!tRaw) notFound();
  const t = tRaw as unknown as Tournament;

  const { data: psRaw } = await supabase
    .from("tournament_participants")
    .select(
      `user_id, status, eliminated_round, cumulative_points,
       user:profiles!tournament_participants_user_id_fkey(username)`,
    )
    .eq("tournament_id", id);
  const participants = (psRaw as unknown as Participant[] | null) ?? [];
  participants.sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return b.cumulative_points - a.cumulative_points;
  });

  const { data: rsRaw } = await supabase
    .from("tournament_rounds")
    .select(
      `id, round_index, game_type, status, phase, bye_user_ids,
       sessions:tournament_round_sessions(game_session_id, group_index,
         session:game_sessions!tournament_round_sessions_game_session_id_fkey(ended_at)
       )`,
    )
    .eq("tournament_id", id)
    .order("round_index", { ascending: true });
  const rounds = (rsRaw as unknown as RoundRow[] | null) ?? [];

  const st = STATUS_LABEL[t.status] ?? { label: t.status, cls: "bg-white/5 text-zinc-300" };
  const isHost = t.host_id === current.user.id;
  const iAm = participants.find((p) => p.user_id === current.user.id);
  const joined = !!iAm;
  const full = participants.length >= t.max_participants;
  const currentRoundRow = rounds.find((r) => r.round_index === t.current_round);
  const allSessionsEnded =
    currentRoundRow && currentRoundRow.sessions.length > 0
      ? currentRoundRow.sessions.every((s) => s.session?.ended_at)
      : false;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current.profile} email={current.user.email} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold text-zinc-50">{t.name}</h1>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>
                {st.label}
              </span>
            </div>
            <p className="mt-1 text-sm text-zinc-400">
              호스트 {t.host?.username ?? "—"} · 참가{" "}
              <span className="font-mono text-zinc-200">
                {participants.length}/{t.max_participants}
              </span>
              {t.status === "running" && (
                <>
                  {" · "}
                  R
                  <span className="font-mono text-zinc-200">
                    {t.current_round}/{t.round_game_types.length}
                  </span>
                </>
              )}
              {t.winner && (
                <>
                  {" · 🏆 "}
                  <span className="font-semibold text-amber-300">{t.winner.username}</span>
                </>
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/tournaments"
              className="rounded-md border border-white/10 px-3 py-1.5 text-sm text-zinc-200 transition hover:bg-white/5"
            >
              목록으로
            </Link>
          </div>
        </div>

        <RealtimeSync tournamentId={t.id} />
        <TournamentActions
          tournamentId={t.id}
          isHost={isHost}
          joined={joined}
          status={t.status}
          full={full}
          canResolve={
            !!allSessionsEnded &&
            t.status === "running" &&
            currentRoundRow?.status === "in_progress"
          }
          autoResolving={currentRoundRow?.status === "resolving"}
          nParticipants={participants.length}
        />

        {/* 라운드 계획 */}
        <div className="mt-6 rounded-xl border border-white/10 bg-zinc-900/40 p-4">
          <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">라운드 계획</h2>
          <ol className="flex flex-wrap gap-1.5">
            {t.round_game_types.map((g, i) => {
              const roundRow = rounds.find((r) => r.round_index === i + 1);
              const done = roundRow?.status === "resolved";
              const inProg = t.current_round === i + 1 && t.status === "running";
              const cls = done
                ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
                : inProg
                  ? "border-amber-400/50 bg-amber-500/10 text-amber-200"
                  : "border-white/10 bg-black/20 text-zinc-300";
              const planned =
                g === "random" ? "🎲 랜덤" : GAME_LABEL[g as keyof typeof GAME_LABEL] ?? g;
              // 실제 선택된 게임 (라운드가 생성된 뒤에만 roundRow 존재)
              const actual =
                roundRow && g === "random"
                  ? GAME_LABEL[roundRow.game_type as keyof typeof GAME_LABEL] ?? roundRow.game_type
                  : null;
              return (
                <li key={i} className={`rounded-md border px-2 py-1 text-xs ${cls}`}>
                  R{i + 1}: {planned}
                  {actual && <span className="ml-1 text-zinc-400">→ {actual}</span>}
                  {done && " ✓"}
                  {inProg && " ▶"}
                </li>
              );
            })}
          </ol>
        </div>

        {/* 참가자 / 순위 */}
        <div className="mt-4 rounded-xl border border-white/10 bg-zinc-900/40">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-2">
            <h2 className="text-xs uppercase tracking-widest text-zinc-400">
              참가자 ({participants.length})
            </h2>
            {t.status !== "recruiting" && (
              <span className="text-[10px] text-zinc-500">누적 포인트 기준 정렬</span>
            )}
          </div>
          {participants.length === 0 ? (
            <p className="p-4 text-sm text-zinc-500">아직 참가자가 없습니다.</p>
          ) : (
            <ul className="divide-y divide-white/5">
              {participants.map((p, idx) => {
                const isMe = p.user_id === current.user.id;
                const elim = p.status === "eliminated";
                return (
                  <li
                    key={p.user_id}
                    className={`flex items-center justify-between px-4 py-2 text-sm ${
                      elim ? "opacity-50" : ""
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {t.status !== "recruiting" && (
                        <span className="w-5 text-right font-mono text-xs text-zinc-500">
                          {idx + 1}
                        </span>
                      )}
                      <span className={isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}>
                        {p.user?.username ?? p.user_id.slice(0, 6)}
                      </span>
                      {isMe && (
                        <span className="rounded bg-emerald-500/20 px-1 text-[10px] text-emerald-300">
                          나
                        </span>
                      )}
                      {elim && (
                        <span className="rounded bg-red-500/20 px-1 text-[10px] text-red-300">
                          R{p.eliminated_round} 탈락
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-zinc-300">
                      {p.cumulative_points.toLocaleString()}P
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* 현재 라운드 세션 */}
        {currentRoundRow && t.status === "running" && (
          <div
            className={`mt-4 rounded-xl border p-4 ${
              currentRoundRow.phase === "deathmatch"
                ? "border-rose-400/40 bg-rose-500/10"
                : "border-amber-400/30 bg-amber-500/5"
            }`}
          >
            <h2
              className={`mb-2 text-xs uppercase tracking-widest ${
                currentRoundRow.phase === "deathmatch" ? "text-rose-300" : "text-amber-300"
              }`}
            >
              R{currentRoundRow.round_index} ·{" "}
              {currentRoundRow.phase === "deathmatch" && "⚔️ 데스매치: "}
              {GAME_LABEL[currentRoundRow.game_type as keyof typeof GAME_LABEL]} 진행 중
            </h2>
            <p className="mb-2 text-xs text-zinc-400">
              {iAm?.status === "active"
                ? "각 그룹에 배정됐습니다. 아래 링크로 입장하세요."
                : "관전 전용 — 아래 세션은 참가자만 입장 가능합니다."}
            </p>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {currentRoundRow.sessions
                .sort((a, b) => a.group_index - b.group_index)
                .map((s) => (
                  <li key={s.game_session_id}>
                    <Link
                      href={`/game/${s.game_session_id}`}
                      className="flex items-center justify-between rounded-md border border-white/10 bg-black/20 px-3 py-2 text-sm text-zinc-200 transition hover:bg-black/40"
                    >
                      <span>그룹 {s.group_index + 1}</span>
                      <span
                        className={`text-xs ${
                          s.session?.ended_at ? "text-emerald-300" : "text-amber-300"
                        }`}
                      >
                        {s.session?.ended_at ? "종료" : "진행 중"}
                      </span>
                    </Link>
                  </li>
                ))}
            </ul>
            {(currentRoundRow.bye_user_ids?.length ?? 0) > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-zinc-300">
                <span className="text-zinc-400">부전승:</span>
                {currentRoundRow.bye_user_ids!.map((uid) => {
                  const u = participants.find((p) => p.user_id === uid);
                  return (
                    <span
                      key={uid}
                      className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-200"
                    >
                      {u?.user?.username ?? uid.slice(0, 8)} · 자동 승리
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
