"use client";

import Link from "next/link";
import { PLAYER_COLORS } from "./logic";

export type RankingEntry = {
  userId: string;
  nickname: string;
  score: number;
  wallsPlaced: number;
  sessionIndex: number;
  rank: number;
};

type Props = {
  rankings: RankingEntry[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  currentUserId: string;
  gameDurationMs: number;
  totalMoves: number;
};

export function ResultModal({
  rankings,
  pointsAwarded,
  currentUserId,
  gameDurationMs,
  totalMoves,
}: Props) {
  const me = rankings.find((r) => r.userId === currentUserId);
  const pointsByUser = new Map<string, number>();
  for (const p of pointsAwarded ?? []) pointsByUser.set(p.userId, p.pointsAwarded);

  const myResult = me
    ? me.rank === 1
      ? { label: "승리", cls: "text-amber-300" }
      : { label: `${me.rank}위`, cls: "text-zinc-200" }
    : { label: "종료", cls: "text-zinc-300" };

  const mins = Math.floor(gameDurationMs / 60000);
  const secs = Math.floor((gameDurationMs % 60000) / 1000);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-4">
      <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl">
        <div className="mb-4 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-zinc-500">게임 종료</p>
            <h2 className={`text-3xl font-bold ${myResult.cls}`}>{myResult.label}</h2>
          </div>
          <div className="text-right text-xs text-zinc-500">
            <div>{mins}분 {secs}초</div>
            <div>{totalMoves} 턴</div>
          </div>
        </div>

        <ol className="mb-5 space-y-2">
          {rankings.map((r) => {
            const color = PLAYER_COLORS[r.sessionIndex];
            const isMe = r.userId === currentUserId;
            const pts = pointsByUser.get(r.userId);
            return (
              <li
                key={r.userId}
                className={`flex items-center justify-between rounded-xl border p-3 ${
                  isMe
                    ? "border-cyan-400/40 bg-cyan-500/5"
                    : "border-white/10 bg-black/30"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`flex h-10 w-10 items-center justify-center rounded-full font-mono text-sm font-bold ${
                      r.rank === 1
                        ? "bg-amber-400 text-black"
                        : r.rank === 2
                          ? "bg-zinc-200 text-black"
                          : r.rank === 3
                            ? "bg-amber-700 text-white"
                            : "bg-white/10 text-zinc-300"
                    }`}
                  >
                    {r.rank}
                  </span>
                  <span
                    className="h-5 w-5 rounded-full"
                    style={{ backgroundColor: color?.piece ?? "#9ca3af" }}
                    aria-label={color?.name}
                  />
                  <div>
                    <div className="font-medium text-zinc-100">
                      {r.nickname}
                      {isMe && (
                        <span className="ml-2 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                          나
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-500">
                      벽 {r.wallsPlaced}개 설치
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-xl font-semibold text-zinc-100">
                    {r.score}
                  </div>
                  <div className="text-[11px] text-zinc-500">영역 점수</div>
                  {pts !== undefined && (
                    <div
                      className={`mt-1 text-xs font-semibold ${
                        pts > 0 ? "text-amber-300" : pts < 0 ? "text-rose-400" : "text-zinc-400"
                      }`}
                    >
                      {pts > 0 ? "+" : ""}
                      {pts} 포인트
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        <div className="flex gap-2">
          <Link
            href="/lobby"
            className="flex-1 rounded-md bg-cyan-500 py-2.5 text-center text-sm font-semibold text-black hover:bg-cyan-400"
          >
            로비로 돌아가기
          </Link>
          <Link
            href="/history"
            className="flex-1 rounded-md border border-white/10 py-2.5 text-center text-sm text-zinc-200 hover:bg-white/5"
          >
            전적 보기
          </Link>
        </div>
      </div>
    </div>
  );
}
