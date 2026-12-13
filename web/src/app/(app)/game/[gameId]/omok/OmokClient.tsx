"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { joinOrReconnect, clearReconnectionToken } from "@/lib/colyseus-reconnect";
import { ForfeitButton } from "../ForfeitButton";
import { GameHeader, GAME_THEME } from "../GameHeader";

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
  color: string;
  stonesPlaced: number;
  lastSpent: number;
  hasSubmitted: boolean;
  connected: boolean;
  rank: number;
  fiveCount: number;
};

type Coord = { r: number; c: number };

type RevealView = {
  r: number;
  c: number;
  winnerUserId: string;
  winnerAmount: number;
  tied: boolean;
  bidderIds: string[];
  bidderAmounts: number[];
};

type StateView = {
  phase: "waiting" | "choosing" | "bidding" | "reveal" | "ended" | string;
  mode: "1v1" | "multi" | string;
  boardSize: number;
  positionsPerRound: number;
  minBidPerPosition: number;
  basePointsPerRound: number;
  maxRounds: number;
  exactFive: boolean;
  tieRule: string;
  currentRound: number;
  chooserUserId: string;
  deadline: number;
  chooseSeconds: number;
  bidSeconds: number;
  currentPositions: Coord[];
  lastReveal: RevealView[];
  stones: Array<{ r: number; c: number; userId: string }>;
  players: PlayerView[];
  winnerId: string;
  endReason: string;
  playerOrder: string[];
};

type FinalResult = {
  reason: "complete" | "forfeit" | "max_rounds";
  winnerId: string | null;
  rankings: Array<{ userId: string; rank: number; fiveCount: number; stonesPlaced: number }>;
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

type ServerState = {
  phase: string;
  mode: string;
  boardSize: number;
  positionsPerRound: number;
  minBidPerPosition: number;
  basePointsPerRound: number;
  maxRounds: number;
  exactFive: boolean;
  tieRule: string;
  currentRound: number;
  chooserUserId: string;
  deadline: number;
  chooseSeconds: number;
  bidSeconds: number;
  winnerId: string;
  endReason: string;
  currentPositions: { toArray(): Array<{ r: number; c: number }> };
  lastReveal: {
    toArray(): Array<{
      r: number;
      c: number;
      winnerUserId: string;
      winnerAmount: number;
      tied: boolean;
      bidderIds: { toArray(): string[] };
      bidderAmounts: { toArray(): number[] };
    }>;
  };
  stones: { toArray(): Array<{ r: number; c: number; userId: string }> };
  players: { forEach(cb: (p: PlayerView, k: string) => void): void };
  playerOrder: { toArray(): string[] };
};

function snapshot(s: ServerState): StateView {
  const players: PlayerView[] = [];
  s.players.forEach((p: PlayerView) => {
    players.push({
      userId: p.userId,
      nickname: p.nickname,
      color: p.color,
      stonesPlaced: p.stonesPlaced,
      lastSpent: p.lastSpent,
      hasSubmitted: p.hasSubmitted,
      connected: p.connected,
      rank: p.rank,
      fiveCount: p.fiveCount,
    });
  });
  return {
    phase: s.phase,
    mode: s.mode,
    boardSize: s.boardSize,
    positionsPerRound: s.positionsPerRound,
    minBidPerPosition: s.minBidPerPosition,
    basePointsPerRound: s.basePointsPerRound,
    maxRounds: s.maxRounds,
    exactFive: s.exactFive,
    tieRule: s.tieRule,
    currentRound: s.currentRound,
    chooserUserId: s.chooserUserId,
    deadline: s.deadline,
    chooseSeconds: s.chooseSeconds,
    bidSeconds: s.bidSeconds,
    currentPositions: s.currentPositions.toArray().map((c) => ({ r: c.r, c: c.c })),
    lastReveal: s.lastReveal.toArray().map((r) => ({
      r: r.r,
      c: r.c,
      winnerUserId: r.winnerUserId,
      winnerAmount: r.winnerAmount,
      tied: r.tied,
      bidderIds: r.bidderIds.toArray(),
      bidderAmounts: r.bidderAmounts.toArray(),
    })),
    stones: s.stones.toArray().map((st) => ({ r: st.r, c: st.c, userId: st.userId })),
    players,
    winnerId: s.winnerId,
    endReason: s.endReason,
    playerOrder: s.playerOrder.toArray(),
  };
}

export function OmokClient({
  gameId,
  roomId: _roomId,
  accessToken,
  colyseusUrl,
  currentUserId,
  alreadyEnded,
}: Props) {
  const [status, setStatus] = useState<ConnStatus>(alreadyEnded ? "ended" : "connecting");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<StateView | null>(null);
  const [myPoints, setMyPoints] = useState(0);
  const [selected, setSelected] = useState<Coord[]>([]);
  const [bidAmounts, setBidAmounts] = useState<number[]>([]);
  const [result, setResult] = useState<FinalResult | null>(null);
  const [now, setNow] = useState(Date.now());
  const roomRef = useRef<Room | null>(null);

  // Colyseus 접속
  useEffect(() => {
    if (alreadyEnded) return;
    let cancelled = false;
    const client = new Client(colyseusUrl);

    (async () => {
      try {
        const room: Room = await joinOrReconnect(client, gameId, "omok", {
          token: accessToken,
          gameId,
        });
        if (cancelled) {
          room.leave();
          return;
        }
        roomRef.current = room;
        setStatus("connected");
        room.onStateChange((s) => {
          setState(snapshot(s as unknown as ServerState));
        });
        room.onMessage("private_state", (msg: { points: number }) => {
          setMyPoints(msg.points);
        });
        room.onMessage("round_started", () => {
          setSelected([]);
          setBidAmounts([]);
        });
        room.onMessage("positions_chosen", () => {
          setSelected([]);
          setBidAmounts(() => {
            const positions = roomRef.current?.state as unknown as ServerState | undefined;
            const n = positions?.positionsPerRound ?? 3;
            const min = positions?.minBidPerPosition ?? 1;
            return Array<number>(n).fill(min);
          });
        });
        room.onMessage("game_ended", (msg: FinalResult) => {
          clearReconnectionToken(gameId);
          setResult(msg);
          setStatus("ended");
        });
        room.onMessage("error_choose", (msg: { reason: string }) => {
          setError(`선택 오류: ${msg.reason}`);
          setTimeout(() => setError(null), 3000);
        });
        room.onMessage("error_bid", (msg: { reason: string }) => {
          setError(`배팅 오류: ${msg.reason}`);
          setTimeout(() => setError(null), 3000);
        });
        room.onLeave(() => {
          setStatus("ended");
        });
      } catch (e) {
        if (cancelled) return;
        setStatus("error");
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      if (roomRef.current) {
        roomRef.current.leave();
        roomRef.current = null;
      }
    };
  }, [gameId, accessToken, colyseusUrl, alreadyEnded]);

  // 시간 tick
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const me = useMemo(() => state?.players.find((p) => p.userId === currentUserId), [
    state,
    currentUserId,
  ]);
  const isMyTurn = state?.phase === "choosing" && state.chooserUserId === currentUserId;
  const remainingMs = Math.max(0, (state?.deadline ?? 0) - now);
  const remainingSec = Math.ceil(remainingMs / 1000);

  // 보드 셀 클릭(선택 중일 때만)
  const onCellClick = (r: number, c: number) => {
    if (!isMyTurn || !state) return;
    // 이미 돌 있으면 X
    const occupied = state.stones.some((s) => s.r === r && s.c === c);
    if (occupied) return;
    const key = `${r},${c}`;
    const already = selected.find((p) => `${p.r},${p.c}` === key);
    if (already) {
      setSelected(selected.filter((p) => `${p.r},${p.c}` !== key));
      return;
    }
    if (selected.length >= state.positionsPerRound) return;
    setSelected([...selected, { r, c }]);
  };

  const onChooseSubmit = () => {
    if (!state || !isMyTurn) return;
    if (selected.length !== state.positionsPerRound) {
      setError(`${state.positionsPerRound}개 위치를 모두 선택하세요.`);
      return;
    }
    roomRef.current?.send("choose", { positions: selected });
  };

  const onBidSubmit = () => {
    if (!state) return;
    roomRef.current?.send("bid", { amounts: bidAmounts });
  };

  const bidSum = bidAmounts.reduce((s, v) => s + v, 0);
  const canBid =
    state?.phase === "bidding" &&
    bidAmounts.length === state.positionsPerRound &&
    bidSum <= myPoints &&
    bidAmounts.every((a) => a >= state.minBidPerPosition) &&
    !me?.hasSubmitted;

  const colorByUser = useMemo(() => {
    const m: Record<string, string> = {};
    for (const p of state?.players ?? []) m[p.userId] = p.color;
    return m;
  }, [state]);

  const nicknameByUser = useMemo(() => {
    const m: Record<string, string> = {};
    for (const p of state?.players ?? []) m[p.userId] = p.nickname;
    return m;
  }, [state]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <GameHeader
        gameType="point_omok_v1"
        gameIdShort={gameId.slice(0, 6)}
        statusLine={
          state && (
            <>
              {state.mode === "1v1" ? "원작 1:1" : `${state.players.length}인 개인전`} · 15×15 · 정확히 5목
            </>
          )
        }
        right={
          <>
            {status === "connected" && state?.phase !== "ended" && (
              <ForfeitButton onConfirm={() => roomRef.current?.send("forfeit")} />
            )}
            <ConnectionBadge status={status} />
          </>
        }
      />

      {status === "connecting" && (
        <p className="rounded-md border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-400">
          서버 접속 중…
        </p>
      )}
      {status === "error" && (
        <p className="rounded-md border border-red-400/30 bg-red-500/10 p-3 text-xs text-red-300">
          접속 실패: {error}
        </p>
      )}
      {error && status !== "error" && (
        <p className="mb-2 rounded-md border border-amber-400/30 bg-amber-500/10 p-2 text-xs text-amber-300">
          {error}
        </p>
      )}

      {state && (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          {/* 메인 */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-300">
              <span>
                R <span className="font-mono text-zinc-100">{state.currentRound}</span>/
                <span className="font-mono text-zinc-500">{state.maxRounds}</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                선택자{" "}
                <span className="font-semibold" style={{ color: colorByUser[state.chooserUserId] }}>
                  {nicknameByUser[state.chooserUserId] ?? "—"}
                </span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                남은 시간{" "}
                <span className="font-mono text-amber-300">{remainingSec}s</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                내 포인트 <span className="font-mono text-emerald-300">{myPoints}</span>
              </span>
            </div>

            <OmokBoard
              size={state.boardSize}
              stones={state.stones}
              currentPositions={state.currentPositions}
              selected={selected}
              lastReveal={state.phase === "reveal" ? state.lastReveal : []}
              colorByUser={colorByUser}
              isSelecting={isMyTurn}
              onCellClick={onCellClick}
            />

            {/* 선택 안내 또는 배팅 UI */}
            {state.phase === "choosing" && isMyTurn && (
              <div className="rounded-xl border border-amber-400/30 bg-amber-500/5 p-3 text-xs text-amber-200">
                <div className="mb-2">
                  직선으로 연속된 빈 교차점 {state.positionsPerRound}개를 선택하세요. 선택: {selected.length}/
                  {state.positionsPerRound}
                </div>
                <button
                  type="button"
                  onClick={onChooseSubmit}
                  disabled={selected.length !== state.positionsPerRound}
                  className="rounded-md bg-amber-400 px-3 py-1.5 font-semibold text-black transition hover:bg-amber-300 disabled:opacity-40"
                >
                  확정
                </button>
              </div>
            )}
            {state.phase === "choosing" && !isMyTurn && (
              <p className="rounded-md border border-white/10 bg-black/20 p-3 text-xs text-zinc-400">
                {nicknameByUser[state.chooserUserId] ?? "선택자"} 가 위치를 고르는 중…
              </p>
            )}

            {state.phase === "bidding" && (
              <BidPanel
                positions={state.currentPositions}
                amounts={bidAmounts}
                setAmounts={setBidAmounts}
                myPoints={myPoints}
                minBid={state.minBidPerPosition}
                submitted={me?.hasSubmitted ?? false}
                onSubmit={onBidSubmit}
                canSubmit={canBid}
              />
            )}

            {state.phase === "reveal" && state.lastReveal.length > 0 && (
              <RevealPanel
                reveals={state.lastReveal}
                colorByUser={colorByUser}
                nicknameByUser={nicknameByUser}
              />
            )}
          </div>

          {/* 사이드 */}
          <SidePanel
            players={state.players}
            currentUserId={currentUserId}
            chooserUserId={state.chooserUserId}
          />
        </div>
      )}

      {/* 종료 */}
      {status === "ended" && result && (
        <FinalModal result={result} colorByUser={colorByUser} nicknameByUser={nicknameByUser} />
      )}
    </div>
  );
}

function OmokBoard(props: {
  size: number;
  stones: Array<{ r: number; c: number; userId: string }>;
  currentPositions: Coord[];
  selected: Coord[];
  lastReveal: RevealView[];
  colorByUser: Record<string, string>;
  isSelecting: boolean;
  onCellClick: (r: number, c: number) => void;
}) {
  const { size, stones, currentPositions, selected, lastReveal, colorByUser, isSelecting, onCellClick } =
    props;
  // SVG 그리드. 셀 간격 = 30px. 패딩 20.
  const cell = 28;
  const pad = 18;
  const width = pad * 2 + cell * (size - 1);

  const stoneByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of stones) m.set(`${s.r},${s.c}`, s.userId);
    return m;
  }, [stones]);
  const selectedKeys = new Set(selected.map((p) => `${p.r},${p.c}`));
  const activeKeys = new Set(currentPositions.map((p) => `${p.r},${p.c}`));
  const revealByKey = new Map(lastReveal.map((r) => [`${r.r},${r.c}`, r]));

  return (
    <div className="overflow-auto rounded-xl border border-white/10 bg-amber-100/5 p-2">
      <svg viewBox={`0 0 ${width} ${width}`} className="block w-full max-w-[560px]">
        {/* 격자 */}
        {Array.from({ length: size }).map((_, i) => (
          <g key={i}>
            <line
              x1={pad}
              y1={pad + cell * i}
              x2={pad + cell * (size - 1)}
              y2={pad + cell * i}
              stroke="#a78248"
              strokeWidth={0.6}
              opacity={0.6}
            />
            <line
              x1={pad + cell * i}
              y1={pad}
              x2={pad + cell * i}
              y2={pad + cell * (size - 1)}
              stroke="#a78248"
              strokeWidth={0.6}
              opacity={0.6}
            />
          </g>
        ))}
        {/* 화점 (5x5 패턴 — 15, 7,7 센터) */}
        {[3, 7, 11].flatMap((r) =>
          [3, 7, 11].map((c) => (
            <circle
              key={`dot-${r}-${c}`}
              cx={pad + cell * c}
              cy={pad + cell * r}
              r={2}
              fill="#a78248"
              opacity={0.7}
            />
          )),
        )}

        {/* 현재 선택된 세 위치 강조 */}
        {Array.from(activeKeys).map((k) => {
          const [r, c] = k.split(",").map((x) => parseInt(x, 10));
          return (
            <rect
              key={`active-${k}`}
              x={pad + cell * c - cell / 2}
              y={pad + cell * r - cell / 2}
              width={cell}
              height={cell}
              fill="#ffcb6b"
              opacity={0.25}
            />
          );
        })}

        {/* 내가 선택 중인 위치 */}
        {Array.from(selectedKeys).map((k) => {
          const [r, c] = k.split(",").map((x) => parseInt(x, 10));
          return (
            <rect
              key={`sel-${k}`}
              x={pad + cell * c - cell / 2 + 3}
              y={pad + cell * r - cell / 2 + 3}
              width={cell - 6}
              height={cell - 6}
              fill="none"
              stroke="#14b8a6"
              strokeWidth={2}
            />
          );
        })}

        {/* 돌 */}
        {stones.map((s) => (
          <circle
            key={`stone-${s.r}-${s.c}`}
            cx={pad + cell * s.c}
            cy={pad + cell * s.r}
            r={cell * 0.42}
            fill={colorByUser[s.userId] ?? "#999"}
            stroke="#0005"
            strokeWidth={0.8}
          />
        ))}

        {/* reveal — 승자 금액 표시 */}
        {Array.from(revealByKey.entries()).map(([k, rv]) => {
          const [r, c] = k.split(",").map((x) => parseInt(x, 10));
          if (!rv.winnerUserId) return null;
          return (
            <text
              key={`rev-${k}`}
              x={pad + cell * c}
              y={pad + cell * r + 4}
              fontSize={10}
              textAnchor="middle"
              fill="#fff"
              style={{ pointerEvents: "none" }}
            >
              {rv.winnerAmount}
            </text>
          );
        })}

        {/* 클릭 영역 (교차점) */}
        {Array.from({ length: size }).map((_, r) =>
          Array.from({ length: size }).map((__, c) => {
            const key = `${r},${c}`;
            const occupied = stoneByKey.has(key);
            return (
              <rect
                key={`click-${key}`}
                x={pad + cell * c - cell / 2}
                y={pad + cell * r - cell / 2}
                width={cell}
                height={cell}
                fill="transparent"
                style={{
                  cursor: isSelecting && !occupied ? "pointer" : "default",
                }}
                onClick={() => onCellClick(r, c)}
              />
            );
          }),
        )}
      </svg>
    </div>
  );
}

function BidPanel(props: {
  positions: Coord[];
  amounts: number[];
  setAmounts: (a: number[]) => void;
  myPoints: number;
  minBid: number;
  submitted: boolean;
  onSubmit: () => void;
  canSubmit: boolean;
}) {
  const { positions, amounts, setAmounts, myPoints, minBid, submitted, onSubmit, canSubmit } = props;
  const sum = amounts.reduce((s, v) => s + v, 0);
  const remaining = myPoints - sum;

  return (
    <div className="rounded-xl border border-indigo-400/30 bg-indigo-500/5 p-3">
      <h3 className="mb-2 text-xs uppercase tracking-widest text-indigo-300">비공개 배팅</h3>
      {submitted ? (
        <p className="text-xs text-emerald-300">제출 완료 — 다른 플레이어 대기 중…</p>
      ) : (
        <>
          <div className="mb-2 grid grid-cols-3 gap-2">
            {positions.map((p, i) => (
              <label key={`${p.r}-${p.c}`} className="flex flex-col gap-1 text-xs text-zinc-300">
                <span>
                  위치 {i + 1}{" "}
                  <span className="text-zinc-500">
                    ({String.fromCharCode(65 + p.c)}
                    {p.r + 1})
                  </span>
                </span>
                <input
                  type="number"
                  min={minBid}
                  value={amounts[i] ?? minBid}
                  onChange={(e) => {
                    const v = Math.max(minBid, Math.floor(Number(e.target.value)) || minBid);
                    const next = [...amounts];
                    next[i] = v;
                    setAmounts(next);
                  }}
                  className="rounded-md border border-white/10 bg-black/40 px-2 py-1 font-mono text-zinc-50 outline-none focus:border-indigo-400"
                />
              </label>
            ))}
          </div>
          <div className="mb-2 flex justify-between text-xs">
            <span className="text-zinc-400">
              총 배팅 <span className="font-mono text-zinc-100">{sum}</span>
            </span>
            <span className={remaining < 0 ? "text-red-300" : "text-emerald-300"}>
              남은 포인트 <span className="font-mono">{remaining}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={onSubmit}
            disabled={!canSubmit}
            className="w-full rounded-md bg-indigo-500 py-2 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-40"
          >
            제출 (수정 불가)
          </button>
        </>
      )}
    </div>
  );
}

function RevealPanel(props: {
  reveals: RevealView[];
  colorByUser: Record<string, string>;
  nicknameByUser: Record<string, string>;
}) {
  const { reveals, colorByUser, nicknameByUser } = props;
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs">
      <h3 className="mb-2 uppercase tracking-widest text-zinc-400">라운드 결과</h3>
      <ul className="flex flex-col gap-1.5">
        {reveals.map((r) => (
          <li
            key={`${r.r}-${r.c}`}
            className="flex flex-wrap items-center gap-2 rounded-md bg-black/30 px-2 py-1.5"
          >
            <span className="font-mono text-zinc-500">
              {String.fromCharCode(65 + r.c)}
              {r.r + 1}
            </span>
            {r.winnerUserId ? (
              <>
                <span
                  className="inline-block h-3 w-3 rounded-full"
                  style={{ background: colorByUser[r.winnerUserId] ?? "#999" }}
                />
                <span className="text-zinc-200">{nicknameByUser[r.winnerUserId]}</span>
                <span className="text-zinc-500">낙찰 {r.winnerAmount}</span>
              </>
            ) : (
              <span className="text-zinc-500">무주공산 (돌 안 놓음)</span>
            )}
            {r.tied && <span className="rounded bg-amber-500/20 px-1 text-amber-300">동점</span>}
            <span className="ml-auto flex gap-1 text-[10px] text-zinc-500">
              {r.bidderIds.map((uid, i) => (
                <span key={uid} className="rounded bg-black/40 px-1">
                  {nicknameByUser[uid] ?? "?"}: {r.bidderAmounts[i]}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SidePanel(props: {
  players: PlayerView[];
  currentUserId: string;
  chooserUserId: string;
}) {
  const { players, currentUserId, chooserUserId } = props;
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
        <h3 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">참가자</h3>
        <ul className="flex flex-col gap-2 text-xs">
          {players.map((p) => (
            <li key={p.userId} className="flex items-center gap-2">
              <span
                className="inline-block h-3 w-3 rounded-full"
                style={{ background: p.color }}
              />
              <span
                className={`flex-1 ${p.userId === currentUserId ? "font-semibold text-zinc-100" : "text-zinc-300"}`}
              >
                {p.nickname}
                {p.userId === chooserUserId && (
                  <span className="ml-1 rounded bg-amber-500/20 px-1 text-amber-300">선택자</span>
                )}
              </span>
              <span className="font-mono text-zinc-400">
                {p.stonesPlaced}개
              </span>
              {p.hasSubmitted && (
                <span className="rounded bg-emerald-500/20 px-1 text-emerald-300">제출</span>
              )}
              {!p.connected && <span className="text-red-400">⚠</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function FinalModal(props: {
  result: FinalResult;
  colorByUser: Record<string, string>;
  nicknameByUser: Record<string, string>;
}) {
  const { result, colorByUser, nicknameByUser } = props;
  const pointsMap = new Map(
    (result.pointsAwarded ?? []).map((p) => [p.userId, p.pointsAwarded] as const),
  );
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl">
        <h2 className="mb-1 text-xl font-semibold text-zinc-50">
          {result.winnerId ? "🏆 승자 결정" : "무승부"}
        </h2>
        <p className="mb-4 text-xs text-zinc-400">
          {result.reason === "complete"
            ? "5목 완성"
            : result.reason === "forfeit"
              ? "상대 기권"
              : "라운드 소진"}
        </p>
        <ol className="flex flex-col gap-1.5">
          {result.rankings.map((r) => (
            <li key={r.userId} className="flex items-center gap-2 rounded-md bg-black/30 px-3 py-2 text-xs">
              <span className="font-mono text-zinc-500">#{r.rank}</span>
              <span
                className="inline-block h-3 w-3 rounded-full"
                style={{ background: colorByUser[r.userId] }}
              />
              <span className="flex-1 text-zinc-200">
                {nicknameByUser[r.userId] ?? r.userId.slice(0, 8)}
              </span>
              <span className="text-zinc-500">
                5목 {r.fiveCount} · 돌 {r.stonesPlaced}
              </span>
              {(() => {
                const pts = pointsMap.get(r.userId);
                if (pts === undefined) return null;
                const cls =
                  pts > 0
                    ? "bg-cyan-500/20 text-cyan-300"
                    : pts < 0
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-white/10 text-zinc-300";
                return (
                  <span className={`rounded px-1.5 py-0.5 ${cls}`}>
                    {pts > 0 ? "+" : ""}
                    {pts}
                  </span>
                );
              })()}
            </li>
          ))}
        </ol>
        <div className="mt-4 flex gap-2">
          <Link
            href="/lobby"
            className="flex-1 rounded-md border border-white/10 py-2 text-center text-xs text-zinc-200 hover:bg-white/5"
          >
            로비로
          </Link>
          <Link
            href="/history"
            className="flex-1 rounded-md bg-cyan-500 py-2 text-center text-xs font-semibold text-black hover:bg-cyan-400"
          >
            전적 보기
          </Link>
        </div>
      </div>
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
