"use client";

import { HandRankLabel, PLAYER_ACCENT, rankKr } from "./logic";
import { PlayCard } from "./Card";

export type HandResultPayload = {
  handIndex: number;
  communityCards: number[];
  pot: number;
  ranks: Array<{
    userId: string;
    label: HandRankLabel;
    tiebreakers: number[];
    cards: number[];
  }>;
  foldedUserIds: string[];
  snipeResults: Array<{
    sniperUserId: string;
    target: string | null;
    predicted: HandRankLabel | null;
    skipped: boolean;
    success: boolean;
  }>;
  snipedUserIds: string[];
  winnerUserIds: string[];
  perPlayerDelta: Array<{ userId: string; delta: number; chipsAfter: number }>;
};

type PlayerMeta = {
  userId: string;
  nickname: string;
  sessionIndex: number;
};

type Props = {
  result: HandResultPayload;
  players: PlayerMeta[];
  totalHands: number;
};

export function ShowdownOverlay({ result, players, totalHands }: Props) {
  const nameOf = (uid: string) => players.find((p) => p.userId === uid)?.nickname ?? uid.slice(0, 6);
  const indexOf = (uid: string) => players.find((p) => p.userId === uid)?.sessionIndex ?? 0;

  const foldedSet = new Set(result.foldedUserIds);
  const snipedSet = new Set(result.snipedUserIds);
  const winnerSet = new Set(result.winnerUserIds);

  return (
    <div className="pointer-events-none fixed inset-0 z-30 flex items-center justify-center bg-black/50 px-4">
      <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border border-white/10 bg-zinc-950/95 p-4 shadow-2xl">
        <div className="mb-3 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-widest text-zinc-500">
              핸드 {result.handIndex + 1} / {totalHands} 결과
            </p>
            <h2 className="text-lg font-semibold text-zinc-100">쇼다운</h2>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          {result.communityCards.map((v, i) => (
            <PlayCard key={i} value={v} size="sm" />
          ))}
        </div>

        <ul className="mb-3 space-y-1.5">
          {players.map((p) => {
            const rank = result.ranks.find((r) => r.userId === p.userId);
            const isFolded = foldedSet.has(p.userId);
            const isSniped = snipedSet.has(p.userId);
            const isWinner = winnerSet.has(p.userId);
            const delta = result.perPlayerDelta.find((d) => d.userId === p.userId);
            const accent = PLAYER_ACCENT[p.sessionIndex] ?? PLAYER_ACCENT[0];
            return (
              <li
                key={p.userId}
                className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 text-sm ${
                  isWinner
                    ? "border-amber-400/50 bg-amber-500/10"
                    : isSniped
                      ? "border-rose-400/40 bg-rose-500/10"
                      : "border-white/5 bg-white/5"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${accent.bg} ring-2 ${accent.ring}`} />
                  <span className="truncate font-medium text-zinc-100">{p.nickname}</span>
                  {isFolded && (
                    <span className="rounded bg-zinc-700/70 px-1.5 py-0.5 text-[10px] text-zinc-300">폴드</span>
                  )}
                  {isSniped && (
                    <span className="rounded bg-rose-600/30 px-1.5 py-0.5 text-[10px] text-rose-200">저격패배</span>
                  )}
                  {isWinner && (
                    <span className="rounded bg-amber-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">승자</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {rank && !isFolded && (
                    <>
                      <div className="flex gap-1">
                        {rank.cards.map((v, i) => (
                          <PlayCard key={i} value={v} size="sm" />
                        ))}
                      </div>
                      <span className="rounded bg-black/40 px-1.5 py-0.5 text-[11px] text-zinc-200">
                        {rankKr(rank.label)}
                      </span>
                    </>
                  )}
                  {delta && (
                    <span
                      className={`font-mono text-xs ${
                        delta.delta > 0
                          ? "text-emerald-300"
                          : delta.delta < 0
                            ? "text-rose-300"
                            : "text-zinc-400"
                      }`}
                    >
                      {delta.delta > 0 ? "+" : ""}
                      {delta.delta}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>

        {result.snipeResults.length > 0 && (
          <div className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs">
            <div className="mb-1 text-[10px] uppercase tracking-widest text-zinc-500">저격 결과</div>
            <ul className="space-y-0.5">
              {result.snipeResults.map((s, i) => {
                if (s.skipped) {
                  return (
                    <li key={i} className="text-zinc-500">
                      <span className="text-zinc-300">{nameOf(s.sniperUserId)}</span> → 저격 스킵
                    </li>
                  );
                }
                const accent = PLAYER_ACCENT[indexOf(s.target ?? "")] ?? PLAYER_ACCENT[0];
                return (
                  <li
                    key={i}
                    className={s.success ? "text-amber-200" : "text-zinc-400"}
                  >
                    <span className="text-zinc-200">{nameOf(s.sniperUserId)}</span> →{" "}
                    <span className={accent.text}>{nameOf(s.target ?? "")}</span>:{" "}
                    {s.predicted && rankKr(s.predicted)}{" "}
                    {s.success ? (
                      <span className="rounded bg-amber-500/30 px-1 text-[10px] font-semibold text-amber-200">
                        적중
                      </span>
                    ) : (
                      <span className="rounded bg-white/10 px-1 text-[10px] text-zinc-400">빗나감</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
