"use client";

import Link from "next/link";
import type { HintToken, RuleTemplate } from "./HintPanel";

/**
 * 게임 종료 결과 모달.
 *   - 최종 등수 (총자산 내림차순)
 *   - 적립 포인트 (Phase 7 전에는 placeholder "---")
 *   - 16개 규칙 전체 공개 (가려진 토큰이 모두 해제된 상태)
 */

export type RankingEntry = {
  userId: string;
  nickname: string;
  totalAsset: number;
  rank: number;
};

type PointsEntry = {
  userId: string;
  pointsAwarded: number;
};

type Props = {
  rankings: RankingEntry[];
  templates: RuleTemplate[];
  pointsAwarded?: PointsEntry[];     // Phase 7에서 채워짐
  currentUserId: string;
};

export function ResultModal({ rankings, templates, pointsAwarded, currentUserId }: Props) {
  const me = rankings.find((r) => r.userId === currentUserId);
  const winner = rankings[0];
  const pointsMap = new Map<string, number>();
  if (pointsAwarded) {
    for (const p of pointsAwarded) pointsMap.set(p.userId, p.pointsAwarded);
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/80 p-4 backdrop-blur-sm">
      <div className="mx-auto my-6 w-full max-w-3xl space-y-5 rounded-2xl border border-white/10 bg-zinc-950 p-6 shadow-2xl">
        {/* 헤더 */}
        <div>
          <div className="text-xs uppercase tracking-widest text-cyan-400">최종 결과</div>
          <h1 className="mt-1 text-3xl font-bold text-zinc-50">
            🏆 {winner?.nickname ?? "—"}
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            20라운드 종료 · 총자산 1위
          </p>
        </div>

        {/* 등수 */}
        <section>
          <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">등수</h2>
          <ol className="space-y-1.5">
            {rankings.map((r) => {
              const isMe = r.userId === currentUserId;
              const pts = pointsMap.get(r.userId);
              return (
                <li
                  key={r.userId}
                  className={`flex items-center justify-between rounded-md px-3 py-2 ${
                    isMe ? "bg-cyan-500/10 text-cyan-100" : "bg-white/5 text-zinc-200"
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm">
                    <span className="w-6 text-right font-mono text-zinc-500">{r.rank}</span>
                    <span className="font-medium">{r.nickname}</span>
                    {isMe && (
                      <span className="rounded bg-cyan-500/20 px-1 py-0 text-[10px] text-cyan-300">
                        나
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span className="font-mono text-zinc-100">
                      {r.totalAsset.toLocaleString()}원
                    </span>
                    <span
                      className={`min-w-14 text-right ${
                        pts == null
                          ? "text-zinc-500"
                          : pts > 0
                            ? "text-amber-300"
                            : pts < 0
                              ? "text-rose-400"
                              : "text-zinc-400"
                      }`}
                    >
                      {pts != null ? `${pts > 0 ? "+" : ""}${pts} pts` : "— pts"}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
          {me && (
            <p className="mt-3 rounded-md bg-white/5 px-3 py-2 text-xs text-zinc-300">
              나: {me.rank}위 · {me.totalAsset.toLocaleString()}원
              {pointsMap.has(me.userId)
                ? ` · ${(pointsMap.get(me.userId) ?? 0) > 0 ? "+" : ""}${pointsMap.get(me.userId)} 포인트 ${(pointsMap.get(me.userId) ?? 0) >= 0 ? "적립" : "차감"}`
                : ""}
            </p>
          )}
        </section>

        {/* 규칙 전체 공개 */}
        <section>
          <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">
            🔓 숨겨져 있던 16개 규칙
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {templates.map((t) => (
              <RevealedRule key={`${t.target}-${t.trigger}`} t={t} />
            ))}
          </div>
        </section>

        {/* 액션 */}
        <div className="flex justify-end gap-2 pt-2">
          <Link
            href="/lobby"
            className="rounded-md bg-cyan-500 px-5 py-2 text-sm font-semibold text-black transition hover:bg-cyan-400"
          >
            로비로 돌아가기
          </Link>
        </div>
      </div>
    </div>
  );
}

function RevealedRule({ t }: { t: RuleTemplate }) {
  const label = t.trigger === "rise" ? "상승" : "하락";
  const color = t.trigger === "rise" ? "text-red-300" : "text-blue-300";
  const sign = t.deltaPct > 0 ? "+" : "";
  return (
    <div className="rounded-md border border-white/10 bg-white/5 p-2.5 font-mono text-[11px]">
      <div className="mb-1 text-[10px] font-semibold text-zinc-300">
        [{t.target}] <span className={color}>{label}</span>
      </div>
      <div>
        {t.tokens.map((tok, i) => renderRevealedToken(tok, i))}{" "}
        <span className={color}>
          → {sign}
          {t.deltaPct}%
        </span>
      </div>
    </div>
  );
}

function renderRevealedToken(tok: HintToken, idx: number): React.ReactNode {
  if (tok.kind === "literal") {
    return (
      <span key={idx} className="text-zinc-400">
        {tok.text}
      </span>
    );
  }
  // 종료 시점엔 전부 공개
  const cls =
    tok.info === "symbol"
      ? "rounded bg-cyan-500/20 px-0.5 text-cyan-200"
      : tok.info === "num"
        ? "rounded bg-amber-500/20 px-0.5 text-amber-200"
        : "rounded bg-purple-500/20 px-0.5 text-purple-200";
  return (
    <span key={idx} className={cls}>
      {tok.value}
    </span>
  );
}
