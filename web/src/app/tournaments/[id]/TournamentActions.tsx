"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  abandonTournament,
  joinTournament,
  leaveTournament,
  resolveRound,
  startTournament,
} from "../actions";

type Props = {
  tournamentId: string;
  isHost: boolean;
  joined: boolean;
  status: string;
  full: boolean;
  canResolve: boolean;
  autoResolving?: boolean;
  nParticipants: number;
};

export function TournamentActions({
  tournamentId,
  isHost,
  joined,
  status,
  full,
  canResolve,
  autoResolving = false,
  nParticipants,
}: Props) {
  const router = useRouter();
  const [pending, startTx] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const onJoin = () =>
    startTx(async () => {
      setError(null);
      const r = await joinTournament(tournamentId);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  const onLeave = () =>
    startTx(async () => {
      setError(null);
      const r = await leaveTournament(tournamentId);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  const onStart = () =>
    startTx(async () => {
      setError(null);
      try {
        const r = await startTournament(tournamentId);
        if (!r.ok) setError(r.error);
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        if (!m.includes("NEXT_REDIRECT")) setError(m);
      }
    });
  const onResolve = () =>
    startTx(async () => {
      setError(null);
      const r = await resolveRound(tournamentId);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  const onAbandon = () => {
    if (!window.confirm("정말 이 대회를 폐기하시겠어요? 되돌릴 수 없습니다.")) return;
    startTx(async () => {
      setError(null);
      const r = await abandonTournament(tournamentId);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  const btn =
    "rounded-md px-4 py-2 text-sm font-semibold transition disabled:opacity-50";

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "recruiting" && !joined && (
        <button
          type="button"
          onClick={onJoin}
          disabled={full || pending}
          className={`${btn} bg-cyan-500 text-black hover:bg-cyan-400`}
        >
          {full ? "가득 참" : "참가"}
        </button>
      )}
      {status === "recruiting" && joined && !isHost && (
        <button
          type="button"
          onClick={onLeave}
          disabled={pending}
          className={`${btn} border border-white/10 bg-black/40 text-zinc-200 hover:bg-black/60`}
        >
          나가기
        </button>
      )}
      {status === "recruiting" && isHost && (
        <button
          type="button"
          onClick={onStart}
          disabled={pending || nParticipants < 2}
          className={`${btn} bg-emerald-500 text-black hover:bg-emerald-400`}
        >
          {nParticipants < 2 ? "참가자 2명 이상 필요" : "대회 시작"}
        </button>
      )}
      {status === "running" && autoResolving && (
        <span className="rounded-md border border-amber-400/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
          자동 집계 중…
        </span>
      )}
      {status === "running" && isHost && !autoResolving && (
        <button
          type="button"
          onClick={onResolve}
          disabled={!canResolve || pending}
          className={`${btn} bg-amber-500 text-black hover:bg-amber-400`}
        >
          {canResolve ? "이번 라운드 집계" : "모든 세션 종료 대기 중"}
        </button>
      )}
      {(status === "recruiting" || status === "running") && isHost && (
        <button
          type="button"
          onClick={onAbandon}
          disabled={pending}
          className={`${btn} border border-rose-400/30 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20`}
        >
          대회 폐기
        </button>
      )}
      {error && (
        <span className="rounded-md bg-red-500/10 px-3 py-1 text-xs text-red-300">
          {error}
        </span>
      )}
    </div>
  );
}
