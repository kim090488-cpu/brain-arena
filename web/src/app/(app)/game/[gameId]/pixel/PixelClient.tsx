"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { CardGrid } from "./CardGrid";
import { PixelGrid } from "./PixelGrid";
import { unionMasks } from "./digits";

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

type PlayerView = {
  userId: string;
  nickname: string;
  sessionIndex: number;
  connected: boolean;
  score: number;
  correctCount: number;
  wrongCount: number;
};

type CardView = { id: number; mask: number[] };

type TargetView = {
  digit: number; // 255 = 비공개 미노출
  mask: number[];
  hidden: boolean;
  revealed: boolean;
  resolved: boolean;
  winnerId: string;
  blacklist: string[];
};

type StateView = {
  phase: "waiting" | "playing" | "ended" | string;
  totalRounds: number;
  currentRound: number;
  expectedPlayers: number;
  answerSeconds: number;
  correctPoints: number;
  hiddenPoints: number;
  cards: CardView[];
  currentTargets: TargetView[];
  activeTargetIndex: number;
  targetPhase: "idle" | "open" | "answering" | "resolved" | string;
  activeAnswererId: string;
  answerDeadline: number;
  players: PlayerView[];
  winnerId: string;
};

type Rankings = Array<{
  userId: string;
  nickname: string;
  score: number;
  correctCount: number;
  wrongCount: number;
  sessionIndex: number;
  rank: number;
}>;

type LogEntry = { id: number; text: string; tone: "info" | "good" | "bad" | "event" };

const PLAYER_COLORS = [
  "#06b6d4",
  "#f43f5e",
  "#f59e0b",
  "#10b981",
  "#8b5cf6",
  "#ec4899",
];

export function PixelClient({
  gameId,
  roomId,
  accessToken,
  colyseusUrl,
  currentUserId,
  alreadyEnded,
}: Props) {
  const [status, setStatus] = useState<ConnStatus>(alreadyEnded ? "ended" : "connecting");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<StateView | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());
  const [finalResult, setFinalResult] = useState<{
    rankings: Rankings;
    pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  } | null>(null);
  const [gameStartedAt] = useState<number>(() => Date.now());
  const [endedAtMs, setEndedAtMs] = useState<number | null>(null);
  const roomRef = useRef<Room | null>(null);
  const logIdRef = useRef(0);
  const prevTargetRef = useRef<{ round: number; idx: number } | null>(null);

  const pushLog = useCallback((text: string, tone: LogEntry["tone"] = "info") => {
    const id = ++logIdRef.current;
    setLogs((prev) => [{ id, text, tone }, ...prev].slice(0, 30));
  }, []);

  useEffect(() => {
    if (status !== "connected") return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (alreadyEnded) return;
    let cancelled = false;
    const client = new Client(colyseusUrl);

    (async () => {
      try {
        let room: Room | null = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            room = await client.joinOrCreate("pixel", { gameId, token: accessToken });
            break;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg.includes("duplicate_room_for_session") && attempt < 3) {
              await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
              continue;
            }
            throw e;
          }
        }
        if (!room) throw new Error("joinOrCreate failed after retries");
        if (cancelled) {
          room.leave(true);
          return;
        }
        roomRef.current = room;
        setStatus("connected");

        const syncView = () => {
          const s = room.state as unknown as {
            phase: string;
            totalRounds: number;
            currentRound: number;
            expectedPlayers: number;
            answerSeconds: number;
            correctPoints: number;
            hiddenPoints: number;
            activeTargetIndex: number;
            targetPhase: string;
            activeAnswererId: string;
            answerDeadline: number;
            winnerId: string;
            cards?: Iterable<{ id: number; mask: Iterable<number> }>;
            currentTargets?: Iterable<{
              digit: number;
              mask: Iterable<number>;
              hidden: boolean;
              revealed: boolean;
              resolved: boolean;
              winnerId: string;
              blacklist: Iterable<string>;
            }>;
            players?: Map<string, PlayerView>;
          };
          if (!s) return;

          const players: PlayerView[] = [];
          s.players?.forEach((p) =>
            players.push({
              userId: p.userId,
              nickname: p.nickname,
              sessionIndex: p.sessionIndex,
              connected: p.connected,
              score: p.score,
              correctCount: p.correctCount,
              wrongCount: p.wrongCount,
            }),
          );
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const cards: CardView[] = [];
          if (s.cards)
            for (const c of s.cards) {
              const mask: number[] = [];
              for (const b of c.mask) mask.push(b);
              cards.push({ id: c.id, mask });
            }

          const currentTargets: TargetView[] = [];
          if (s.currentTargets)
            for (const t of s.currentTargets) {
              const mask: number[] = [];
              for (const b of t.mask) mask.push(b);
              const blacklist: string[] = [];
              for (const u of t.blacklist) blacklist.push(u);
              currentTargets.push({
                digit: t.digit,
                mask,
                hidden: t.hidden,
                revealed: t.revealed,
                resolved: t.resolved,
                winnerId: t.winnerId,
                blacklist,
              });
            }

          setState({
            phase: s.phase,
            totalRounds: s.totalRounds,
            currentRound: s.currentRound,
            expectedPlayers: s.expectedPlayers,
            answerSeconds: s.answerSeconds,
            correctPoints: s.correctPoints,
            hiddenPoints: s.hiddenPoints,
            cards,
            currentTargets,
            activeTargetIndex: s.activeTargetIndex,
            targetPhase: s.targetPhase,
            activeAnswererId: s.activeAnswererId,
            answerDeadline: s.answerDeadline,
            players,
            winnerId: s.winnerId,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage(
          "round_started",
          (msg: { round: number; totalRounds: number; hiddenCount: number }) => {
            pushLog(
              `라운드 ${msg.round}/${msg.totalRounds} 시작${msg.hiddenCount > 0 ? ` · 비공개 목표 ${msg.hiddenCount}개 포함` : ""}`,
              "event",
            );
            prevTargetRef.current = null;
          },
        );

        room.onMessage(
          "target_opened",
          (msg: { targetIndex: number; digit: number; hidden: boolean }) => {
            setSelectedIds(new Set());
            prevTargetRef.current = {
              round: state?.currentRound ?? 0,
              idx: msg.targetIndex,
            };
            if (msg.hidden && msg.digit === 255) {
              pushLog(`목표 ${msg.targetIndex + 1} — 비공개`, "event");
            } else {
              pushLog(
                `목표 ${msg.targetIndex + 1} 공개: ${msg.digit}${msg.hidden ? " (비공개 ★ 3점)" : ""}`,
                "event",
              );
            }
          },
        );

        room.onMessage(
          "buzz_won",
          (msg: { userId: string; deadline: number; targetIndex: number }) => {
            const p = state?.players.find((x) => x.userId === msg.userId);
            const name = p?.nickname ?? msg.userId.slice(0, 6);
            pushLog(`${name} 버저 획득 (10초)`, "good");
          },
        );

        room.onMessage(
          "answer_correct",
          (msg: { userId: string; points: number; hidden: boolean }) => {
            const p = state?.players.find((x) => x.userId === msg.userId);
            const name = p?.nickname ?? msg.userId.slice(0, 6);
            pushLog(
              `정답 — ${name} +${msg.points}점${msg.hidden ? " (비공개)" : ""}`,
              "good",
            );
          },
        );

        room.onMessage("answer_wrong", (msg: { userId: string }) => {
          const p = state?.players.find((x) => x.userId === msg.userId);
          const name = p?.nickname ?? msg.userId.slice(0, 6);
          pushLog(`오답 — ${name}`, "bad");
        });

        room.onMessage("answer_timeout", (msg: { userId: string }) => {
          const p = state?.players.find((x) => x.userId === msg.userId);
          const name = p?.nickname ?? msg.userId.slice(0, 6);
          pushLog(`시간 초과 — ${name}`, "bad");
        });

        room.onMessage(
          "target_resolved",
          (msg: { targetIndex: number; digit: number; winnerUserId: string | null }) => {
            if (!msg.winnerUserId) {
              pushLog(`목표 ${msg.targetIndex + 1} (${msg.digit}) — 전원 실패`, "bad");
            }
          },
        );

        room.onMessage("hidden_revealed", (msg: { digit: number }) => {
          pushLog(`비공개 목표 공개: ${msg.digit}`, "event");
        });

        room.onMessage("round_ended", (msg: { round: number }) => {
          pushLog(`라운드 ${msg.round} 종료`, "event");
        });

        room.onMessage(
          "game_ended",
          (msg: {
            rankings: Rankings;
            pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
          }) => {
            setEndedAtMs(Date.now());
            setFinalResult({ rankings: msg.rankings, pointsAwarded: msg.pointsAwarded });
          },
        );

        room.onMessage("buzz_rejected", (msg: { reason: string }) =>
          pushLog(`버저 거부: ${msg.reason}`, "bad"),
        );
        room.onMessage("submit_rejected", (msg: { reason: string }) =>
          pushLog(`제출 거부: ${msg.reason}`, "bad"),
        );

        room.onError((code, message) => {
          setStatus("error");
          setError(`[${code}] ${message ?? "unknown"}`);
        });

        room.onLeave(() => {
          if (cancelled) return;
          setStatus("ended");
        });
      } catch (e) {
        if (cancelled) return;
        console.error("[pixel] connect failed:", e);
        setStatus("error");
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      const room = roomRef.current;
      roomRef.current = null;
      if (room) room.leave(true);
    };
    // state는 handler용으로만 쓰므로 deps에서 제외(핸들러가 stale일 때는 pushLog에서 fallback 처리됨)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, accessToken, colyseusUrl, alreadyEnded, pushLog]);

  const activeTarget: TargetView | null =
    state && state.activeTargetIndex >= 0
      ? state.currentTargets[state.activeTargetIndex] ?? null
      : null;

  const isAnswering = state?.targetPhase === "answering";
  const isMyTurn = isAnswering && state?.activeAnswererId === currentUserId;
  const canBuzz =
    state?.phase === "playing" &&
    state.targetPhase === "open" &&
    !!activeTarget &&
    !activeTarget.resolved &&
    !activeTarget.blacklist.includes(currentUserId);

  const timeLeftMs =
    isAnswering && state ? Math.max(0, state.answerDeadline - now) : 0;
  const timePct =
    isAnswering && state
      ? Math.min(100, (timeLeftMs / (state.answerSeconds * 1000)) * 100)
      : 0;

  const previewMask = useMemo(() => {
    if (!state) return [] as number[];
    const masks: number[][] = [];
    for (const id of selectedIds) {
      const c = state.cards.find((x) => x.id === id);
      if (c) masks.push(c.mask);
    }
    return unionMasks(masks);
  }, [state, selectedIds]);

  const toggleCard = (id: number) => {
    if (!isMyTurn) return;
    setSelectedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const onBuzz = () => {
    if (!canBuzz || !state) return;
    roomRef.current?.send("buzz", { targetIndex: state.activeTargetIndex });
  };

  const onSubmit = () => {
    if (!isMyTurn) return;
    if (selectedIds.size === 0) return;
    roomRef.current?.send("submit", { cardIds: [...selectedIds] });
  };

  const onClearSelection = () => setSelectedIds(new Set());

  const rankedPlayers = useMemo(() => {
    if (!state) return [] as PlayerView[];
    return [...state.players].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
      return a.sessionIndex - b.sessionIndex;
    });
  }, [state]);

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 sm:px-6 sm:py-6">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">픽셀 넘버</h1>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              {gameId.slice(0, 8)}
            </span>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              room {roomId.slice(0, 8)}
            </span>
          </div>
          {state && (
            <p className="mt-1 text-sm text-zinc-400">
              phase <span className="font-mono text-zinc-200">{state.phase}</span>
              {state.currentRound > 0 && (
                <>
                  {" · "}round{" "}
                  <span className="font-mono text-zinc-200">
                    {state.currentRound}/{state.totalRounds}
                  </span>
                </>
              )}
            </p>
          )}
        </div>
        <ConnectionBadge status={status} />
      </header>

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          픽셀 넘버 서버에 접속 중…
        </div>
      )}

      {status === "error" && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300">
          <div className="font-medium text-red-200">연결 실패</div>
          <div className="mt-1 whitespace-pre-wrap">{error ?? "알 수 없는 오류"}</div>
          <Link
            href="/lobby"
            className="mt-3 inline-block rounded-md border border-red-400/30 px-3 py-1 text-xs text-red-200 hover:bg-red-500/10"
          >
            로비로 돌아가기
          </Link>
        </div>
      )}

      {status === "connected" && state && (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <section className="space-y-4">
            <TargetBar state={state} activeTarget={activeTarget} timeLeftMs={timeLeftMs} timePct={timePct} />

            {state.phase === "waiting" && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
                참가자 접속 대기 중… ({state.players.length}/{state.expectedPlayers})
              </div>
            )}

            {state.phase !== "waiting" && (
              <>
                <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 sm:p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h2 className="text-xs uppercase tracking-widest text-zinc-400">
                      픽셀 카드 ({state.cards.length}장)
                    </h2>
                    {isMyTurn && (
                      <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        답변 중 · 카드를 선택해 제출
                      </span>
                    )}
                  </div>
                  <CardGrid
                    cards={state.cards}
                    selectedIds={selectedIds}
                    disabled={!isMyTurn}
                    onToggle={toggleCard}
                  />
                </div>

                <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="text-xs uppercase tracking-widest text-zinc-500">선택한 카드</div>
                      <div className="mt-1 font-mono text-sm text-zinc-200">
                        {selectedIds.size === 0
                          ? "—"
                          : [...selectedIds]
                              .sort((a, b) => a - b)
                              .map((i) => `#${i + 1}`)
                              .join(" + ")}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div>
                        <div className="text-xs uppercase tracking-widest text-zinc-500">미리보기</div>
                        <div className="mt-1">
                          <PixelGrid mask={previewMask} cellSize={10} gap={1} onColor="bg-emerald-300" />
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <button
                          type="button"
                          onClick={onSubmit}
                          disabled={!isMyTurn || selectedIds.size === 0}
                          className={`rounded-md px-4 py-2 text-sm font-semibold transition ${
                            isMyTurn && selectedIds.size > 0
                              ? "bg-emerald-500 text-black hover:bg-emerald-400 active:scale-95"
                              : "bg-white/5 text-zinc-600"
                          }`}
                        >
                          제출
                        </button>
                        <button
                          type="button"
                          onClick={onClearSelection}
                          disabled={!isMyTurn || selectedIds.size === 0}
                          className="rounded-md border border-white/10 px-4 py-1 text-xs text-zinc-300 transition hover:bg-white/5 disabled:opacity-40"
                        >
                          선택 해제
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <BuzzBar
                  state={state}
                  canBuzz={canBuzz}
                  isAnswering={isAnswering ?? false}
                  isMyTurn={isMyTurn}
                  onBuzz={onBuzz}
                  activeTargetBlacklist={activeTarget?.blacklist ?? []}
                  currentUserId={currentUserId}
                />
              </>
            )}
          </section>

          <aside className="space-y-4">
            <Scoreboard
              players={rankedPlayers}
              currentUserId={currentUserId}
              activeUserId={isAnswering ? state.activeAnswererId : ""}
            />
            <TargetsSummary
              targets={state.currentTargets}
              activeIndex={state.activeTargetIndex}
              totalRounds={state.totalRounds}
              currentRound={state.currentRound}
              hiddenPoints={state.hiddenPoints}
              correctPoints={state.correctPoints}
            />
            <LogPanel logs={logs} />
          </aside>
        </div>
      )}

      {finalResult && state && (
        <FinalModal
          rankings={finalResult.rankings}
          pointsAwarded={finalResult.pointsAwarded}
          currentUserId={currentUserId}
          totalRounds={state.totalRounds}
          durationMs={(endedAtMs ?? gameStartedAt) - gameStartedAt}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------
// 서브 컴포넌트
// ------------------------------------------------------------

function ConnectionBadge({ status }: { status: ConnStatus }) {
  const map: Record<ConnStatus, { label: string; cls: string }> = {
    connecting: { label: "접속 중", cls: "bg-amber-500/20 text-amber-300" },
    connected: { label: "접속됨", cls: "bg-green-500/20 text-green-300" },
    error: { label: "오류", cls: "bg-red-500/20 text-red-300" },
    ended: { label: "종료", cls: "bg-white/10 text-zinc-300" },
  };
  const { label, cls } = map[status];
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${cls}`}>{label}</span>;
}

function TargetBar({
  state,
  activeTarget,
  timeLeftMs,
  timePct,
}: {
  state: StateView;
  activeTarget: TargetView | null;
  timeLeftMs: number;
  timePct: number;
}) {
  const isAnswering = state.targetPhase === "answering";
  const showHidden = activeTarget?.hidden && activeTarget.digit === 255;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-zinc-900/40 p-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex flex-col items-center gap-1">
        <div className="text-[10px] uppercase tracking-widest text-zinc-500">
          {state.phase === "ended"
            ? "종료"
            : state.phase === "waiting"
              ? "대기"
              : state.activeTargetIndex >= 0
                ? `목표 ${state.activeTargetIndex + 1}`
                : "전환 중"}
        </div>
        {activeTarget ? (
          showHidden ? (
            <div className="flex h-24 w-20 items-center justify-center rounded-md border border-dashed border-amber-400/50 bg-amber-500/5 font-mono text-4xl font-bold text-amber-300">
              ?
            </div>
          ) : (
            <PixelGrid
              mask={activeTarget.mask}
              cellSize={12}
              gap={2}
              onColor={activeTarget.hidden ? "bg-amber-300" : "bg-emerald-300"}
            />
          )
        ) : (
          <div className="h-24 w-20 rounded-md border border-dashed border-white/10" />
        )}
        {activeTarget?.hidden && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
            비공개 · {state.hiddenPoints}점
          </span>
        )}
      </div>
      <div className="flex-1">
        <div className="flex items-center justify-between text-xs text-zinc-400">
          <span>
            라운드{" "}
            <span className="font-mono text-zinc-200">
              {state.currentRound}/{state.totalRounds}
            </span>
          </span>
          <span className="font-mono">
            {isAnswering ? `${(timeLeftMs / 1000).toFixed(1)}s` : "—"}
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div
            className={`h-full transition-all duration-200 ${
              timePct > 40 ? "bg-emerald-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
            }`}
            style={{ width: `${timePct}%` }}
          />
        </div>
        <div className="mt-2 text-xs text-zinc-400">
          {state.phase === "ended"
            ? "게임 종료"
            : state.targetPhase === "open"
              ? "버저 대기 중"
              : state.targetPhase === "answering"
                ? `답변 중: ${state.activeAnswererId.slice(0, 6)}`
                : state.targetPhase === "resolved"
                  ? "다음 목표로…"
                  : "라운드 전환 중…"}
        </div>
      </div>
    </div>
  );
}

function BuzzBar({
  state,
  canBuzz,
  isAnswering,
  isMyTurn,
  onBuzz,
  activeTargetBlacklist,
  currentUserId,
}: {
  state: StateView;
  canBuzz: boolean;
  isAnswering: boolean;
  isMyTurn: boolean;
  onBuzz: () => void;
  activeTargetBlacklist: string[];
  currentUserId: string;
}) {
  const answerer = state.players.find((p) => p.userId === state.activeAnswererId);
  const amBlacklisted = activeTargetBlacklist.includes(currentUserId);

  return (
    <div className="sticky bottom-3 z-10 rounded-xl border border-white/10 bg-zinc-900/90 p-3 backdrop-blur">
      {isAnswering ? (
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm text-zinc-200">
            {isMyTurn ? (
              <>
                <span className="font-semibold text-emerald-300">당신의 답변 차례</span>
                <span className="ml-2 text-xs text-zinc-400">카드 선택 후 제출 버튼</span>
              </>
            ) : (
              <>
                답변 중:{" "}
                <span className="font-semibold text-zinc-100">
                  {answerer?.nickname ?? state.activeAnswererId.slice(0, 6)}
                </span>
              </>
            )}
          </div>
          <div className="rounded-full bg-amber-500/20 px-3 py-1 text-xs font-semibold text-amber-300">
            Answering…
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs text-zinc-400">
            {amBlacklisted
              ? "이 목표에서 답변 기회를 사용했습니다."
              : state.targetPhase === "open"
                ? "버저를 눌러 답변 권한을 확보하세요."
                : "다음 목표 대기…"}
          </div>
          <button
            type="button"
            onClick={onBuzz}
            disabled={!canBuzz}
            className={`rounded-full px-6 py-2 text-sm font-bold transition ${
              canBuzz
                ? "bg-rose-500 text-white shadow-lg shadow-rose-500/40 hover:bg-rose-400 active:scale-95"
                : "bg-white/5 text-zinc-600"
            }`}
          >
            버저
          </button>
        </div>
      )}
    </div>
  );
}

function Scoreboard({
  players,
  currentUserId,
  activeUserId,
}: {
  players: PlayerView[];
  currentUserId: string;
  activeUserId: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">순위</h2>
      <ol className="space-y-1.5">
        {players.map((p, i) => {
          const color = PLAYER_COLORS[p.sessionIndex % PLAYER_COLORS.length];
          const isMe = p.userId === currentUserId;
          const isActive = p.userId === activeUserId;
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded-md border px-2 py-1.5 text-sm ${
                isActive ? "border-amber-400/50 bg-amber-500/5" : "border-transparent"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-5 text-center font-mono text-xs text-zinc-400">{i + 1}</span>
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: color }} />
                <span className={`truncate ${isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}`}>
                  {p.nickname}
                </span>
                {isMe && (
                  <span className="rounded bg-emerald-500/20 px-1 text-[10px] text-emerald-300">나</span>
                )}
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 text-[10px] text-red-300">끊김</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <span className="font-mono text-zinc-100">{p.score}</span>
                <span className="text-green-300">+{p.correctCount}</span>
                <span className="text-rose-300">-{p.wrongCount}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function TargetsSummary({
  targets,
  activeIndex,
  totalRounds,
  currentRound,
  hiddenPoints,
  correctPoints,
}: {
  targets: TargetView[];
  activeIndex: number;
  totalRounds: number;
  currentRound: number;
  hiddenPoints: number;
  correctPoints: number;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">
        현재 라운드 {currentRound}/{totalRounds}
      </h2>
      <ul className="space-y-1.5">
        {targets.map((t, i) => {
          const active = i === activeIndex;
          return (
            <li
              key={i}
              className={`flex items-center justify-between rounded-md border px-2 py-1.5 text-xs ${
                active
                  ? "border-amber-400/50 bg-amber-500/5"
                  : t.resolved
                    ? "border-emerald-400/20 bg-emerald-500/5"
                    : "border-white/10"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-zinc-400">#{i + 1}</span>
                <span
                  className={`font-mono text-lg font-bold ${
                    t.hidden && t.digit === 255 ? "text-amber-300" : "text-zinc-100"
                  }`}
                >
                  {t.hidden && t.digit === 255 ? "?" : t.digit}
                </span>
                {t.hidden && (
                  <span className="rounded bg-amber-500/15 px-1 text-[10px] font-semibold text-amber-300">
                    {hiddenPoints}점
                  </span>
                )}
                {!t.hidden && (
                  <span className="rounded bg-white/5 px-1 text-[10px] text-zinc-400">
                    {correctPoints}점
                  </span>
                )}
              </div>
              <span className="text-[10px] text-zinc-400">
                {t.resolved
                  ? t.winnerId
                    ? "해결"
                    : "미해결"
                  : active
                    ? "진행 중"
                    : "대기"}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function LogPanel({ logs }: { logs: LogEntry[] }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">이벤트 로그</h2>
      {logs.length === 0 ? (
        <p className="text-xs text-zinc-500">아직 이벤트가 없습니다.</p>
      ) : (
        <ul className="max-h-60 space-y-1 overflow-y-auto text-xs">
          {logs.map((l) => (
            <li
              key={l.id}
              className={`rounded px-2 py-1 ${
                l.tone === "good"
                  ? "bg-green-500/10 text-green-200"
                  : l.tone === "bad"
                    ? "bg-red-500/10 text-red-200"
                    : l.tone === "event"
                      ? "bg-amber-500/10 text-amber-200"
                      : "text-zinc-300"
              }`}
            >
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FinalModal({
  rankings,
  pointsAwarded,
  currentUserId,
  totalRounds,
  durationMs,
}: {
  rankings: Rankings;
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  currentUserId: string;
  totalRounds: number;
  durationMs: number;
}) {
  const pMap = new Map(pointsAwarded?.map((p) => [p.userId, p.pointsAwarded]) ?? []);
  const myRank = rankings.find((r) => r.userId === currentUserId)?.rank ?? null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6">
        <h2 className="mb-1 text-2xl font-semibold text-zinc-50">게임 종료</h2>
        <p className="mb-4 text-xs text-zinc-400">
          {totalRounds}라운드 · {Math.floor(durationMs / 60000)}분 {Math.floor((durationMs % 60000) / 1000)}초
        </p>
        <ol className="space-y-2">
          {rankings.map((r) => {
            const color = PLAYER_COLORS[r.sessionIndex % PLAYER_COLORS.length];
            const isMe = r.userId === currentUserId;
            const earned = pMap.get(r.userId) ?? 0;
            return (
              <li
                key={r.userId}
                className={`flex items-center justify-between rounded-md border px-3 py-2 ${
                  isMe ? "border-emerald-400/40 bg-emerald-500/5" : "border-white/10 bg-black/20"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-6 text-center font-mono text-sm text-zinc-300">{r.rank}위</span>
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: color }} />
                  <span className={`truncate text-sm ${isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}`}>
                    {r.nickname}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-zinc-100">{r.score}점</span>
                  <span className="text-green-300">+{r.correctCount}</span>
                  <span className="text-rose-300">-{r.wrongCount}</span>
                  <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-emerald-300">
                    +{earned}P
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        {myRank && (
          <p className="mt-4 text-center text-sm text-zinc-300">
            당신은 <span className="font-semibold text-emerald-300">{myRank}위</span>로 마쳤습니다.
          </p>
        )}
        <div className="mt-4 flex gap-2">
          <Link
            href="/lobby"
            className="flex-1 rounded-md border border-white/10 py-2 text-center text-sm text-zinc-200 transition hover:bg-white/5"
          >
            로비로
          </Link>
          <Link
            href="/history"
            className="flex-1 rounded-md bg-emerald-500 py-2 text-center text-sm font-semibold text-black transition hover:bg-emerald-400"
          >
            내 기록
          </Link>
        </div>
      </div>
    </div>
  );
}
