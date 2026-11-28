"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { Cylinder } from "./Cylinder";
import { ActionPanel, type ActionMode } from "./ActionPanel";
import { TriggerModal } from "./TriggerModal";
import { PLAYER_ACCENT, type SlotKnowledge } from "./logic";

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
  credits: number;
  alive: boolean;
  eliminatedRound: number;
  shotsAt: number;
  shotsHit: number;
  investigationsMade: number;
};

type StateView = {
  phase: string;
  cylinderSlots: number;
  bulletCount: number;
  startingCredits: number;
  eliminationTarget: number;
  investigationCost: number;
  rotationCost: number;
  bulletExchangeCost: number;
  roundIndex: number;
  pointer: number;
  currentPlayerIndex: number;
  turnDeadline: number;
  eliminatedCount: number;
  players: PlayerView[];
};

type LogEntry = { id: number; text: string; tone: "info" | "good" | "bad" | "event" };

type FinalRanking = {
  userId: string;
  nickname: string;
  sessionIndex: number;
  alive: boolean;
  credits: number;
  eliminatedRound: number;
  shotsAt: number;
  shotsHit: number;
  investigationsMade: number;
  rank: number;
  points: number;
};

type FinalResult = {
  rankings: FinalRanking[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

export function RussianClient({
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
  const [now, setNow] = useState<number>(() => Date.now());
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [knownSlots, setKnownSlots] = useState<Map<number, boolean>>(new Map());
  const [actionMode, setActionMode] = useState<ActionMode>("idle");
  const [exchangeA, setExchangeA] = useState<number | null>(null);
  const [finalResult, setFinalResult] = useState<FinalResult | null>(null);
  const [gameStartedAt] = useState<number>(() => Date.now());
  const [endedAtMs, setEndedAtMs] = useState<number | null>(null);
  const roomRef = useRef<Room | null>(null);
  const logIdRef = useRef(0);

  const pushLog = (text: string, tone: LogEntry["tone"] = "info") => {
    const id = ++logIdRef.current;
    setLogs((prev) => [{ id, text, tone }, ...prev].slice(0, 30));
  };

  useEffect(() => {
    if (status !== "connected") return;
    const t = setInterval(() => setNow(Date.now()), 250);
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
            room = await client.joinOrCreate("russian", { gameId, token: accessToken });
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
            cylinderSlots: number;
            bulletCount: number;
            startingCredits: number;
            eliminationTarget: number;
            investigationCost: number;
            rotationCost: number;
            bulletExchangeCost: number;
            roundIndex: number;
            pointer: number;
            currentPlayerIndex: number;
            turnDeadline: number;
            eliminatedCount: number;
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
              credits: p.credits,
              alive: p.alive,
              eliminatedRound: p.eliminatedRound,
              shotsAt: p.shotsAt,
              shotsHit: p.shotsHit,
              investigationsMade: p.investigationsMade,
            }),
          );
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          setState({
            phase: s.phase,
            cylinderSlots: s.cylinderSlots,
            bulletCount: s.bulletCount,
            startingCredits: s.startingCredits,
            eliminationTarget: s.eliminationTarget,
            investigationCost: s.investigationCost,
            rotationCost: s.rotationCost,
            bulletExchangeCost: s.bulletExchangeCost,
            roundIndex: s.roundIndex,
            pointer: s.pointer,
            currentPlayerIndex: s.currentPlayerIndex,
            turnDeadline: s.turnDeadline,
            eliminatedCount: s.eliminatedCount,
            players,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage("turn", () => {
          setActionMode("idle");
          setExchangeA(null);
        });

        room.onMessage(
          "investigation_result",
          (msg: { slot: number; hit: boolean }) => {
            setKnownSlots((prev) => {
              const next = new Map(prev);
              next.set(msg.slot, msg.hit);
              return next;
            });
            pushLog(`${msg.slot + 1}번 조사: ${msg.hit ? "총알" : "빈 칸"}`, msg.hit ? "bad" : "good");
          },
        );

        room.onMessage("cylinder_rotated", () => {
          setKnownSlots(new Map());
          pushLog("실린더 회전 — 조사 정보 초기화", "event");
        });

        room.onMessage(
          "action_result",
          (msg: { userId: string; kind: string; a?: number; b?: number; slot?: number }) => {
            const p = roomRef.current?.state as unknown as {
              players?: Map<string, { nickname: string }>;
            };
            const name = p?.players?.get(msg.userId)?.nickname ?? msg.userId.slice(0, 6);
            if (msg.kind === "investigate" && msg.slot !== undefined) {
              if (msg.userId !== currentUserId) pushLog(`${name} — ${msg.slot + 1}번 조사`, "info");
            } else if (msg.kind === "rotate") {
              pushLog(`${name} — 회전`, "info");
            } else if (msg.kind === "exchange" && msg.a !== undefined && msg.b !== undefined) {
              pushLog(`${name} — ${msg.a + 1}↔${msg.b + 1} 교환`, "info");
              // 내 조사 기록도 swap 반영
              setKnownSlots((prev) => {
                const next = new Map(prev);
                const va = next.get(msg.a!);
                const vb = next.get(msg.b!);
                if (va !== undefined) next.set(msg.b!, va); else next.delete(msg.b!);
                if (vb !== undefined) next.set(msg.a!, vb); else next.delete(msg.a!);
                return next;
              });
            }
          },
        );

        room.onMessage(
          "shot_result",
          (msg: { shooter: string; target: string; slot: number; hit: boolean; auto: boolean }) => {
            const p = roomRef.current?.state as unknown as {
              players?: Map<string, { nickname: string }>;
            };
            const shooter = p?.players?.get(msg.shooter)?.nickname ?? msg.shooter.slice(0, 6);
            const target = p?.players?.get(msg.target)?.nickname ?? msg.target.slice(0, 6);
            pushLog(
              `${shooter}${msg.auto ? "(자동)" : ""} → ${target}에게 ${msg.slot + 1}번 격발: ${msg.hit ? "💥 적중" : "탁 — 빈 칸"}`,
              msg.hit ? "bad" : "good",
            );
            // 포인터 전진했으니 그 slot의 조사 기록은 유효 (슬롯 내용은 그대로; 다만 다음 사이클에 다시 돌아오면 그대로 유효)
          },
        );

        room.onMessage(
          "eliminated",
          (msg: { userId: string; round: number }) => {
            const p = roomRef.current?.state as unknown as {
              players?: Map<string, { nickname: string }>;
            };
            const name = p?.players?.get(msg.userId)?.nickname ?? msg.userId.slice(0, 6);
            pushLog(`${name} 탈락 (라운드 ${msg.round + 1})`, "bad");
          },
        );

        room.onMessage("action_rejected", (msg: { reason: string }) => {
          pushLog(`거부: ${msg.reason}`, "bad");
        });

        room.onMessage(
          "game_ended",
          (msg: {
            rankings: FinalRanking[];
            pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
          }) => {
            setEndedAtMs(Date.now());
            setFinalResult({ rankings: msg.rankings, pointsAwarded: msg.pointsAwarded });
            pushLog("게임 종료", "event");
          },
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
        console.error("[russian] connect failed:", e);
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
  }, [gameId, accessToken, colyseusUrl, alreadyEnded, currentUserId]);

  const me = state?.players.find((p) => p.userId === currentUserId);
  const isMyTurn = !!state && state.currentPlayerIndex === (me?.sessionIndex ?? -1);
  const isActionPhase = state?.phase === "action";
  const isTriggerPhase = state?.phase === "trigger";

  // 실린더에 표시할 지식 배열
  const knowledge: SlotKnowledge[] = useMemo(() => {
    if (!state) return [];
    return Array.from({ length: state.cylinderSlots }).map((_, i) => {
      const v = knownSlots.get(i);
      if (v === undefined) return "unknown";
      return v ? "bullet" : "empty";
    });
  }, [state, knownSlots]);

  // slot-pick 모드 하이라이트
  const highlightedSlots = useMemo(() => {
    if (!isMyTurn || !isActionPhase) return new Set<number>();
    if (actionMode === "idle") return new Set<number>();
    if (!state) return new Set<number>();
    // 모든 slot이 선택 가능 (서버에서 비용/중복 검증)
    return new Set<number>(Array.from({ length: state.cylinderSlots }).map((_, i) => i));
  }, [isMyTurn, isActionPhase, actionMode, state]);

  const handleSlotClick = (slot: number) => {
    if (!isMyTurn || !isActionPhase) return;
    if (actionMode === "investigate") {
      roomRef.current?.send("investigate", { slot });
      setActionMode("idle");
    } else if (actionMode === "exchange_a") {
      setExchangeA(slot);
      setActionMode("exchange_b");
    } else if (actionMode === "exchange_b" && exchangeA !== null) {
      if (slot === exchangeA) {
        pushLog("같은 칸은 교환할 수 없습니다", "bad");
        return;
      }
      roomRef.current?.send("exchange", { a: exchangeA, b: slot });
      setExchangeA(null);
      setActionMode("idle");
    }
  };

  const rotate = () => {
    roomRef.current?.send("rotate", {});
    setKnownSlots(new Map()); // 로컬도 비관적으로 리셋 (서버 broadcast도 오지만 선반영)
  };
  const endAction = () => {
    roomRef.current?.send("end_action", {});
    setActionMode("idle");
    setExchangeA(null);
  };
  const submitTrigger = (target: string) => {
    roomRef.current?.send("trigger", { target });
  };

  const timeLeftMs = state ? Math.max(0, state.turnDeadline - now) : 0;
  const currentUser = state?.players[state.currentPlayerIndex];

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">러시안 룰렛</h1>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              {gameId.slice(0, 8)}
            </span>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              room {roomId.slice(0, 8)}
            </span>
          </div>
          {state && (
            <p className="mt-1 text-sm text-zinc-400">
              라운드 <span className="font-mono text-zinc-200">{state.roundIndex + 1}</span>
              {" · "}phase <span className="font-mono text-zinc-200">{state.phase}</span>
              {" · "}탈락 <span className="font-mono text-zinc-200">{state.eliminatedCount}/{state.eliminationTarget}</span>
            </p>
          )}
        </div>
        <ConnectionBadge status={status} />
      </header>

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          러시안 룰렛 서버에 접속 중…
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
            {/* 현재 턴 안내 */}
            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {currentUser && (
                    <>
                      <span
                        className={`h-3 w-3 rounded-full ${PLAYER_ACCENT[currentUser.sessionIndex]?.bg ?? ""} ring-1 ${PLAYER_ACCENT[currentUser.sessionIndex]?.ring ?? ""}`}
                      />
                      <span className="font-medium text-zinc-200">{currentUser.nickname}</span>
                      <span className="text-zinc-500">
                        의{" "}
                        {state.phase === "action"
                          ? "액션 단계"
                          : state.phase === "trigger"
                            ? "방아쇠 단계"
                            : state.phase === "between"
                              ? "턴 전환"
                              : state.phase}
                      </span>
                    </>
                  )}
                </div>
                {(state.phase === "action" || state.phase === "trigger") && (
                  <span className="font-mono text-zinc-400">{(timeLeftMs / 1000).toFixed(1)}s</span>
                )}
              </div>
            </div>

            {/* 실린더 */}
            <div className="rounded-3xl border border-zinc-800 bg-gradient-to-b from-zinc-900 to-black p-4 shadow-inner">
              <Cylinder
                slots={state.cylinderSlots}
                pointer={state.pointer}
                knowledge={knowledge}
                highlightedSlots={highlightedSlots}
                pickedSlot={exchangeA}
                onSlotClick={handleSlotClick}
              />
              <div className="mt-3 flex items-center justify-center gap-6 text-[11px] text-zinc-400">
                <div className="flex items-center gap-1">
                  <span className="inline-block h-3 w-3 rounded-full bg-amber-500" />
                  <span>포인터 (다음 격발 칸)</span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="inline-block h-3 w-3 rounded-full bg-red-500" />
                  <span>총알 (내가 조사한)</span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="inline-block h-3 w-3 rounded-full bg-gray-700" />
                  <span>빈 칸 (내가 조사한)</span>
                </div>
              </div>
            </div>

            {/* 액션 패널 */}
            <ActionPanel
              disabled={!isMyTurn || !isActionPhase || !me?.alive}
              disabledReason={
                !me?.alive
                  ? "탈락했습니다."
                  : !isMyTurn
                    ? "상대 차례입니다."
                    : !isActionPhase
                      ? "지금은 액션 단계가 아닙니다."
                      : undefined
              }
              credits={me?.credits ?? 0}
              investigationCost={state.investigationCost}
              rotationCost={state.rotationCost}
              bulletExchangeCost={state.bulletExchangeCost}
              mode={actionMode}
              onSetMode={(m) => {
                setActionMode(m);
                if (m !== "exchange_b") setExchangeA(null);
              }}
              onRotate={rotate}
              onEndAction={endAction}
            />
          </section>

          <aside className="space-y-3">
            <PlayerList players={state.players} currentUserId={currentUserId} currentIndex={state.currentPlayerIndex} />
            <LogPanel logs={logs} />
            <LegendPanel />
          </aside>
        </div>
      )}

      {isTriggerPhase && isMyTurn && state && me && me.alive && (
        <TriggerModal
          players={state.players.map((p) => ({
            userId: p.userId,
            nickname: p.nickname,
            sessionIndex: p.sessionIndex,
            alive: p.alive,
            isMe: p.userId === currentUserId,
          }))}
          pointer={state.pointer}
          deadline={state.turnDeadline}
          now={now}
          onSubmit={submitTrigger}
        />
      )}

      {finalResult && state && (
        <FinalResultOverlay
          rankings={finalResult.rankings}
          pointsAwarded={finalResult.pointsAwarded}
          currentUserId={currentUserId}
          durationMs={(endedAtMs ?? gameStartedAt) - gameStartedAt}
        />
      )}
    </div>
  );
}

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

function PlayerList({
  players,
  currentUserId,
  currentIndex,
}: {
  players: PlayerView[];
  currentUserId: string;
  currentIndex: number;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">플레이어</h2>
      <ol className="space-y-1">
        {players.map((p) => {
          const accent = PLAYER_ACCENT[p.sessionIndex] ?? PLAYER_ACCENT[0];
          const isMe = p.userId === currentUserId;
          const isCurrent = p.sessionIndex === currentIndex;
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded px-2 py-1 text-xs ${
                isCurrent
                  ? `${accent.bg} ring-1 ${accent.ring}`
                  : isMe
                    ? "bg-cyan-500/5 text-cyan-100"
                    : ""
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${accent.bg} ring-1 ${accent.ring}`} />
                <span
                  className={`truncate font-medium ${
                    !p.alive ? "text-zinc-500 line-through" : "text-zinc-200"
                  }`}
                >
                  {p.nickname}
                </span>
                {isMe && (
                  <span className="rounded bg-cyan-500/20 px-1 text-[9px] text-cyan-300">나</span>
                )}
                {!p.alive && (
                  <span className="rounded bg-rose-500/20 px-1 text-[9px] text-rose-300">탈락</span>
                )}
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 text-[9px] text-red-300">끊김</span>
                )}
              </div>
              <span className="font-mono text-zinc-100">{p.credits}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function LogPanel({ logs }: { logs: LogEntry[] }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">로그</h2>
      {logs.length === 0 ? (
        <p className="text-xs text-zinc-500">아직 이벤트가 없습니다.</p>
      ) : (
        <ul className="max-h-56 space-y-0.5 overflow-y-auto text-[11px]">
          {logs.map((l) => (
            <li
              key={l.id}
              className={`rounded px-1.5 py-0.5 ${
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

function LegendPanel() {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-[11px] text-zinc-400">
      <h2 className="mb-1.5 text-xs uppercase tracking-widest text-zinc-400">규칙</h2>
      <ul className="list-disc space-y-0.5 pl-4">
        <li>턴마다 액션(크레딧 소비) → 방아쇠(자기 or 타겟)</li>
        <li>조사: 칸 내용 확인(본인만)</li>
        <li>회전: 총알 배치 랜덤 셔플</li>
        <li>교환: 두 칸 내용 swap</li>
        <li>탈락 목표 수에 도달하면 종료</li>
      </ul>
    </div>
  );
}

function FinalResultOverlay({
  rankings,
  pointsAwarded,
  currentUserId,
  durationMs,
}: {
  rankings: FinalRanking[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  currentUserId: string;
  durationMs: number;
}) {
  const me = rankings.find((r) => r.userId === currentUserId);
  const pointsByUser = new Map<string, number>();
  for (const p of pointsAwarded ?? []) pointsByUser.set(p.userId, p.pointsAwarded);
  const myLabel = me
    ? me.rank === 1
      ? { text: "승리", cls: "text-amber-300" }
      : { text: `${me.rank}위`, cls: "text-zinc-200" }
    : { text: "종료", cls: "text-zinc-300" };
  const mins = Math.floor(durationMs / 60000);
  const secs = Math.floor((durationMs % 60000) / 1000);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-4">
      <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
        <div className="mb-3 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-zinc-500">게임 종료</p>
            <h2 className={`text-3xl font-bold ${myLabel.cls}`}>{myLabel.text}</h2>
          </div>
          <div className="text-right text-xs text-zinc-500">
            <div>{mins}분 {secs}초</div>
          </div>
        </div>
        <ol className="mb-4 space-y-2">
          {rankings.map((r) => {
            const accent = PLAYER_ACCENT[r.sessionIndex] ?? PLAYER_ACCENT[0];
            const isMe = r.userId === currentUserId;
            const pts = pointsByUser.get(r.userId);
            return (
              <li
                key={r.userId}
                className={`flex items-center justify-between rounded-xl border p-3 ${
                  isMe ? "border-cyan-400/40 bg-cyan-500/5" : "border-white/10 bg-black/30"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-full font-mono text-sm font-bold ${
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
                  <span className={`h-4 w-4 rounded-full ${accent.bg} ring-2 ${accent.ring}`} />
                  <div>
                    <div className={`font-medium ${r.alive ? "text-zinc-100" : "text-zinc-400 line-through"}`}>
                      {r.nickname}
                      {isMe && (
                        <span className="ml-2 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                          나
                        </span>
                      )}
                      {!r.alive && (
                        <span className="ml-2 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                          탈락 R{r.eliminatedRound + 1}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      격발 {r.shotsAt} · 적중 {r.shotsHit} · 조사 {r.investigationsMade}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-lg font-semibold text-zinc-100">{r.credits}</div>
                  <div className="text-[10px] text-zinc-500">크레딧</div>
                  {pts !== undefined && (
                    <div className="mt-0.5 text-xs font-semibold text-amber-300">+{pts} 포인트</div>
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
