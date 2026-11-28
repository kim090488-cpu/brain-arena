"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { CubeScene } from "./CubeScene";
import { PadKey } from "./PadKey";
import { playCorrect, playWrong } from "./sound";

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
  lockUntil: number;
};

type StateView = {
  phase: "waiting" | "playing" | "stage_end" | "ended" | string;
  totalStages: number;
  expectedPlayers: number;
  stageSeconds: number;
  stage: number;
  heightmap: number[][];
  heightmapSize: number;
  stageStartedAt: number;
  stageDeadline: number;
  lastWinnerIndex: number;
  lastCorrect: number;
  lastStage: number;
  players: PlayerView[];
  winnerId: string;
};

type Rankings = Array<{
  userId: string;
  nickname: string;
  score: number;
  sessionIndex: number;
  rank: number;
}>;

type FinalResult = {
  rankings: Rankings;
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

const PLAYER_COLORS = [
  { bg: "bg-cyan-500/15", ring: "ring-cyan-400/60", text: "text-cyan-300", solid: "bg-cyan-500", dot: "#06b6d4" },
  { bg: "bg-rose-500/15", ring: "ring-rose-400/60", text: "text-rose-300", solid: "bg-rose-500", dot: "#f43f5e" },
  { bg: "bg-amber-500/15", ring: "ring-amber-400/60", text: "text-amber-300", solid: "bg-amber-500", dot: "#f59e0b" },
  { bg: "bg-emerald-500/15", ring: "ring-emerald-400/60", text: "text-emerald-300", solid: "bg-emerald-500", dot: "#10b981" },
];

function flatToMap(flat: number[], size: number): number[][] {
  if (size <= 0) return [];
  const map: number[][] = [];
  for (let x = 0; x < size; x++) {
    const row: number[] = [];
    for (let z = 0; z < size; z++) row.push(flat[x * size + z] ?? 0);
    map.push(row);
  }
  return map;
}

export function CubeCountClient({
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
  const [input, setInput] = useState<string>("");
  const [shake, setShake] = useState(false);
  const [now, setNow] = useState<number>(() => Date.now());
  const [finalResult, setFinalResult] = useState<FinalResult | null>(null);
  const [gameStartedAt] = useState<number>(() => Date.now());
  const [endedAtMs, setEndedAtMs] = useState<number | null>(null);
  const roomRef = useRef<Room | null>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 간이 tick (타이머 바)
  useEffect(() => {
    if (status !== "connected") return;
    const t = setInterval(() => setNow(Date.now()), 150);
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
            room = await client.joinOrCreate("cubecount", { gameId, token: accessToken });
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
            totalStages: number;
            expectedPlayers: number;
            stageSeconds: number;
            stage: number;
            heightmapSize: number;
            heightmap?: Iterable<number>;
            stageStartedAt: number;
            stageDeadline: number;
            lastWinnerIndex: number;
            lastCorrect: number;
            lastStage: number;
            winnerId: string;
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
              lockUntil: p.lockUntil,
            }),
          );
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const flat: number[] = [];
          if (s.heightmap) for (const v of s.heightmap) flat.push(v);
          const heightmap = flatToMap(flat, s.heightmapSize);

          setState({
            phase: s.phase,
            totalStages: s.totalStages,
            expectedPlayers: s.expectedPlayers,
            stageSeconds: s.stageSeconds,
            stage: s.stage,
            heightmap,
            heightmapSize: s.heightmapSize,
            stageStartedAt: s.stageStartedAt,
            stageDeadline: s.stageDeadline,
            lastWinnerIndex: s.lastWinnerIndex,
            lastCorrect: s.lastCorrect,
            lastStage: s.lastStage,
            players,
            winnerId: s.winnerId,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage("stage_started", () => {
          setInput("");
        });

        room.onMessage(
          "stage_ended",
          (msg: { stage: number; correct: number; winnerUserId: string | null }) => {
            if (msg.winnerUserId === currentUserId) {
              playCorrect();
            }
          },
        );

        room.onMessage("guess_wrong", () => {
          playWrong();
          setInput("");
          setShake(true);
          if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
          shakeTimerRef.current = setTimeout(() => setShake(false), 260);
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
        console.error("[cubecount] connect failed:", e);
        setStatus("error");
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      const room = roomRef.current;
      roomRef.current = null;
      if (room) room.leave(true);
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    };
  }, [gameId, accessToken, colyseusUrl, alreadyEnded, currentUserId]);

  const me = state?.players.find((p) => p.userId === currentUserId);
  const myIndex = me?.sessionIndex ?? -1;
  const myColor = myIndex >= 0 ? PLAYER_COLORS[myIndex] : PLAYER_COLORS[0];

  const myLockRemainMs = me ? Math.max(0, me.lockUntil - now) : 0;
  const myLocked = myLockRemainMs > 0;

  const timeLeftMs = state ? Math.max(0, state.stageDeadline - now) : 0;
  const totalStageMs = state ? state.stageSeconds * 1000 : 90_000;
  const timePct = state && state.phase === "playing"
    ? Math.min(100, (timeLeftMs / totalStageMs) * 100)
    : 0;

  const onDigit = (d: number) => {
    if (myLocked) return;
    if (!state || state.phase !== "playing") return;
    setInput((cur) => (cur.length >= 4 ? cur : cur + String(d)));
  };
  const onBackspace = () => {
    if (myLocked) return;
    setInput((cur) => cur.slice(0, -1));
  };
  const onSubmit = () => {
    if (myLocked) return;
    if (!state || state.phase !== "playing") return;
    const v = Number(input);
    if (!Number.isFinite(v) || input.length === 0) return;
    roomRef.current?.send("guess", { value: v });
  };

  const stageEndWinner = useMemo(() => {
    if (!state) return null;
    if (state.phase !== "stage_end" && state.phase !== "playing") return null;
    if (state.lastWinnerIndex < 0) return null;
    return state.players.find((p) => p.sessionIndex === state.lastWinnerIndex) ?? null;
  }, [state]);

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">큐브 세기</h1>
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
              {state.stage > 0 && (
                <>
                  {" · "}stage{" "}
                  <span className="font-mono text-zinc-200">
                    {state.stage}/{state.totalStages}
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
          큐브 세기 서버에 접속 중…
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
        <div className="grid gap-5 lg:grid-cols-[1fr_280px]">
          <section className="space-y-4">
            {state.phase !== "ended" && state.stage > 0 && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>
                    스테이지 <span className="font-mono text-zinc-200">{state.stage}</span>/
                    {state.totalStages}
                  </span>
                  <span className="font-mono">
                    {state.phase === "playing" ? `${(timeLeftMs / 1000).toFixed(1)}s` : "—"}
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
              </div>
            )}

            <div className="relative h-[420px] overflow-hidden rounded-xl border border-white/10 bg-zinc-950">
              {state.heightmap.length > 0 && (
                <CubeScene
                  heightmap={state.heightmap}
                  showLabels={state.phase === "stage_end"}
                />
              )}
              {state.phase === "stage_end" && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-center">
                  <div className="text-xs uppercase tracking-widest text-zinc-400">
                    스테이지 {state.lastStage}
                  </div>
                  <div className="text-5xl font-bold text-emerald-300">
                    {state.lastCorrect}
                  </div>
                  <div className="text-sm text-zinc-300">
                    {stageEndWinner ? (
                      <>
                        정답자: <span className="font-semibold text-zinc-100">{stageEndWinner.nickname}</span>
                      </>
                    ) : (
                      "시간 초과 — 아무도 맞히지 못함"
                    )}
                  </div>
                </div>
              )}
              {state.phase === "waiting" && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40 text-sm text-zinc-300">
                  참가자 접속 대기 중…
                </div>
              )}
            </div>

            {state.phase !== "ended" && me && (
              <div
                className={`relative overflow-hidden rounded-xl border p-3 ${myColor.bg} ring-1 ${myColor.ring} ${shake ? "animate-[shake_0.25s]" : ""}`}
              >
                <style jsx>{`
                  @keyframes shake {
                    0%, 100% { transform: translateX(0); }
                    20% { transform: translateX(-6px); }
                    40% { transform: translateX(6px); }
                    60% { transform: translateX(-4px); }
                    80% { transform: translateX(4px); }
                  }
                `}</style>
                <div className="mb-2 flex items-center justify-between">
                  <div className={`flex items-center gap-1.5 text-xs font-semibold ${myColor.text}`}>
                    <span className={`inline-block h-2 w-2 rounded-full ${myColor.solid}`} />
                    <span>{me.nickname}</span>
                    <span className="rounded bg-white/10 px-1 text-[10px] text-zinc-300">나</span>
                  </div>
                  <span className="font-mono text-sm text-zinc-100">{me.score}점</span>
                </div>
                <div className="mb-2 flex h-14 items-center justify-end rounded-md bg-black/50 px-4 font-mono text-3xl font-bold text-zinc-50">
                  {input || <span className="text-zinc-600">-</span>}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                    <PadKey key={d} label={d} disabled={myLocked} onClick={() => onDigit(d)} />
                  ))}
                  <PadKey label="⌫" variant="back" disabled={myLocked} onClick={onBackspace} />
                  <PadKey label={0} disabled={myLocked} onClick={() => onDigit(0)} />
                  <PadKey
                    label="제출"
                    variant="submit"
                    disabled={myLocked || input.length === 0 || state.phase !== "playing"}
                    onClick={onSubmit}
                  />
                </div>
                {myLocked && (
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black/80">
                    <p className="text-xs uppercase tracking-widest text-rose-400">오답 · 대기</p>
                    <p className="font-mono text-4xl font-bold text-rose-300">
                      {(myLockRemainMs / 1000).toFixed(1)}s
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          <aside className="space-y-4">
            <PlayerPanel players={state.players} currentUserId={currentUserId} nowMs={now} />
            <LegendPanel totalStages={state.totalStages} stageSeconds={state.stageSeconds} />
          </aside>
        </div>
      )}

      {finalResult && state && (
        <ResultOverlay
          rankings={finalResult.rankings}
          pointsAwarded={finalResult.pointsAwarded}
          currentUserId={currentUserId}
          totalStages={state.totalStages}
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

function PlayerPanel({
  players,
  currentUserId,
  nowMs,
}: {
  players: PlayerView[];
  currentUserId: string;
  nowMs: number;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">플레이어</h2>
      <ol className="space-y-1.5">
        {players.map((p) => {
          const color = PLAYER_COLORS[p.sessionIndex] ?? PLAYER_COLORS[0];
          const isMe = p.userId === currentUserId;
          const lockRemain = Math.max(0, p.lockUntil - nowMs);
          const locked = lockRemain > 0;
          return (
            <li
              key={p.userId}
              className="flex items-center justify-between rounded-md border border-transparent px-2 py-1.5 text-sm"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-3.5 w-3.5 rounded-full"
                  style={{ backgroundColor: color.dot }}
                />
                <span className={`truncate ${isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}`}>
                  {p.nickname}
                </span>
                {isMe && (
                  <span className="rounded bg-emerald-500/20 px-1 text-[10px] text-emerald-300">나</span>
                )}
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 text-[10px] text-red-300">끊김</span>
                )}
                {locked && (
                  <span className="rounded bg-rose-500/20 px-1 font-mono text-[10px] text-rose-300">
                    잠금 {(lockRemain / 1000).toFixed(1)}s
                  </span>
                )}
              </div>
              <span className="font-mono text-xs text-zinc-100">{p.score}점</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function LegendPanel({ totalStages, stageSeconds }: { totalStages: number; stageSeconds: number }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4 text-xs text-zinc-400">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">규칙 요약</h2>
      <ul className="list-disc space-y-1 pl-4">
        <li>총 {totalStages}스테이지. 매 스테이지 큐브 개수를 먼저 맞힌 사람이 1점</li>
        <li>스테이지당 {stageSeconds}초, 초과 시 전원 0점</li>
        <li>오답 시 본인만 입력 잠금(5~10초, 스테이지 올라갈수록 길어짐)</li>
        <li>가장 많이 맞힌 플레이어가 승리</li>
      </ul>
    </div>
  );
}

function ResultOverlay({
  rankings,
  pointsAwarded,
  currentUserId,
  totalStages,
  durationMs,
}: {
  rankings: Rankings;
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  currentUserId: string;
  totalStages: number;
  durationMs: number;
}) {
  const points = new Map(pointsAwarded?.map((p) => [p.userId, p.pointsAwarded]) ?? []);
  const myRank = rankings.find((r) => r.userId === currentUserId)?.rank ?? null;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6">
        <h2 className="mb-1 text-2xl font-semibold text-zinc-50">게임 종료</h2>
        <p className="mb-4 text-xs text-zinc-400">
          {totalStages}스테이지 · {Math.floor(durationMs / 60000)}분 {Math.floor((durationMs % 60000) / 1000)}초
        </p>
        <ol className="space-y-2">
          {rankings.map((r) => {
            const color = PLAYER_COLORS[r.sessionIndex] ?? PLAYER_COLORS[0];
            const isMe = r.userId === currentUserId;
            const earned = points.get(r.userId) ?? 0;
            return (
              <li
                key={r.userId}
                className={`flex items-center justify-between rounded-md border px-3 py-2 ${
                  isMe ? "border-emerald-400/40 bg-emerald-500/5" : "border-white/10 bg-black/20"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-6 text-center font-mono text-sm text-zinc-300">
                    {r.rank}위
                  </span>
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{ backgroundColor: color.dot }}
                  />
                  <span className={`truncate text-sm ${isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}`}>
                    {r.nickname}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-zinc-100">{r.score}점</span>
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
