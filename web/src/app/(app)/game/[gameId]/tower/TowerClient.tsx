"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

type BlockView = {
  id: number;
  kind: "digit" | "op";
  op: string;
  value: number;
};

type PlayerView = {
  userId: string;
  nickname: string;
  score: number;
  connected: boolean;
  passedThisRound: boolean;
  currentBid: number;
};

type StateView = {
  phase: "waiting" | "problem_reveal" | "bidding" | "challenge" | "resolve" | "ended" | string;
  round: number;
  targetScore: number;
  targetNumber: number;
  optimalMoves: number;
  maxBid: number;
  challengerId: string;
  challengerBid: number;
  movesUsed: number;
  phaseDeadline: number;
  winnerId: string;
  blocks: Record<string, BlockView>;
  towers: number[][]; // towers[i] = blockId 배열 (위→아래)
  players: PlayerView[];
};

type ServerBlock = { id: number; kind: string; op: string; value: number };
type ServerTower = { blockIds: { toArray(): number[] } };
type ServerPlayer = PlayerView;
type ServerState = {
  phase: string;
  round: number;
  targetScore: number;
  targetNumber: number;
  optimalMoves: number;
  maxBid: number;
  challengerId: string;
  challengerBid: number;
  movesUsed: number;
  phaseDeadline: number;
  winnerId: string;
  blocks: { forEach(cb: (b: ServerBlock, k: string) => void): void };
  towers: { toArray(): ServerTower[] };
  players: { forEach(cb: (p: ServerPlayer, k: string) => void): void };
  playerOrder: { toArray(): string[] };
};

function snapshot(s: ServerState): StateView {
  const blocks: Record<string, BlockView> = {};
  s.blocks.forEach((b) => {
    blocks[String(b.id)] = {
      id: b.id,
      kind: (b.kind as "digit" | "op") ?? "digit",
      op: b.op ?? "",
      value: b.value,
    };
  });
  const towers: number[][] = s.towers.toArray().map((t) => t.blockIds.toArray());
  const players: PlayerView[] = [];
  const order = s.playerOrder.toArray();
  const byId = new Map<string, PlayerView>();
  s.players.forEach((p) => byId.set(p.userId, { ...p }));
  for (const uid of order) {
    const p = byId.get(uid);
    if (p) players.push(p);
  }
  return {
    phase: s.phase,
    round: s.round,
    targetScore: s.targetScore,
    targetNumber: s.targetNumber,
    optimalMoves: s.optimalMoves,
    maxBid: s.maxBid,
    challengerId: s.challengerId,
    challengerBid: s.challengerBid,
    movesUsed: s.movesUsed,
    phaseDeadline: s.phaseDeadline,
    winnerId: s.winnerId,
    blocks,
    towers,
    players,
  };
}

export function TowerClient({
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
  const [log, setLog] = useState<string[]>([]);
  const [now, setNow] = useState(Date.now());
  const [bidInput, setBidInput] = useState<string>("");
  const [selectedBlocks, setSelectedBlocks] = useState<Array<{ tower: number; index: number }>>([]);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (alreadyEnded) return;
    let cancelled = false;
    const client = new Client(colyseusUrl);
    client
      .joinById("", { token: accessToken, gameId })
      .catch(() => client.join("tower", { token: accessToken, gameId }))
      .then((room) => {
        if (cancelled) {
          room.leave();
          return;
        }
        roomRef.current = room;
        setStatus("connected");
        room.onStateChange((s) => setState(snapshot(s as unknown as ServerState)));
        room.onMessage("round_started", (m: { round: number; target: number; optimalMoves: number; maxBid: number }) => {
          setLog((l) => [...l, `R${m.round} 목표 ${m.target} · 최적 ${m.optimalMoves} · 상한 ${m.maxBid}`]);
          setSelectedBlocks([]);
          setBidInput("");
        });
        room.onMessage("bid_placed", (m: { userId: string; value: number }) => {
          setLog((l) => [...l, `${m.userId.slice(0, 6)} 선언 ${m.value}`]);
        });
        room.onMessage("pass_placed", (m: { userId: string }) => {
          setLog((l) => [...l, `${m.userId.slice(0, 6)} 포기`]);
        });
        room.onMessage("bid_rejected", (m: { reason: string; value: number }) => {
          setError(`선언 거부: ${m.reason} (${m.value})`);
          setTimeout(() => setError(null), 2500);
        });
        room.onMessage("challenge_started", (m: { challengerId: string; bid: number }) => {
          setLog((l) => [...l, `도전: ${m.challengerId.slice(0, 6)} (${m.bid}회)`]);
        });
        room.onMessage("move_applied", (m: { userId: string; from: number; to: number; movesUsed: number }) => {
          setLog((l) => [...l, `move ${m.from}→${m.to} (${m.movesUsed})`]);
        });
        room.onMessage("flip_applied", (m: { movesUsed: number }) => {
          setLog((l) => [...l, `flip (${m.movesUsed})`]);
          setSelectedBlocks([]);
        });
        room.onMessage("challenge_resolved", (m: { success: boolean; reason: string; movesUsed: number; bid: number }) => {
          setLog((l) => [...l, `결과: ${m.success ? "성공" : "실패"} · ${m.reason} · ${m.movesUsed}/${m.bid}`]);
          setSelectedBlocks([]);
        });
        room.onMessage("round_skipped", () => {
          setLog((l) => [...l, "라운드 스킵 (선언 없음)"]);
        });
        room.onMessage("game_ended", () => setStatus("ended"));
        room.onLeave(() => setStatus("ended"));
      })
      .catch((e: Error) => {
        setStatus("error");
        setError(e.message);
      });
    return () => {
      cancelled = true;
      if (roomRef.current) {
        roomRef.current.leave();
        roomRef.current = null;
      }
    };
  }, [gameId, accessToken, colyseusUrl, alreadyEnded]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const me = useMemo(
    () => state?.players.find((p) => p.userId === currentUserId),
    [state, currentUserId],
  );
  const isChallenger = state?.challengerId === currentUserId && state.phase === "challenge";
  const canBid = state?.phase === "bidding" && !me?.passedThisRound;
  const remainingSec = Math.max(0, Math.ceil(((state?.phaseDeadline ?? 0) - now) / 1000));

  const onSubmitBid = () => {
    const v = parseInt(bidInput, 10);
    if (!Number.isInteger(v)) return;
    roomRef.current?.send("bid", { value: v });
    setBidInput("");
  };
  const onPass = () => roomRef.current?.send("pass");
  const onMove = (from: number, to: number) => {
    if (!isChallenger) return;
    roomRef.current?.send("move", { from, to });
  };
  const onFlip = () => {
    if (!isChallenger) return;
    if (selectedBlocks.length < 2) return;
    roomRef.current?.send("flip", { coords: selectedBlocks });
  };
  const onSubmitTower = (towerIndex: number) => {
    if (!isChallenger) return;
    roomRef.current?.send("submit", { tower: towerIndex });
  };
  const toggleBlockSelect = (tower: number, index: number) => {
    if (!isChallenger) return;
    setSelectedBlocks((prev) => {
      const idx = prev.findIndex((c) => c.tower === tower && c.index === index);
      if (idx >= 0) return prev.filter((_, i) => i !== idx);
      return [...prev, { tower, index }];
    });
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-zinc-50">수식 타워</h1>
          <p className="text-xs text-zinc-400">
            {state?.players.length ?? 0}인 경쟁 · 목표 {state?.targetScore ?? "?"}점
          </p>
        </div>
        <Link
          href="/lobby"
          className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5"
        >
          로비
        </Link>
      </div>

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
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-300">
              <span>
                R <span className="font-mono text-zinc-100">{state.round}</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                목표 <span className="font-mono text-cyan-300">{state.targetNumber}</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                phase <span className="font-mono text-amber-300">{state.phase}</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                남은 <span className="font-mono text-amber-300">{remainingSec}s</span>
              </span>
              {state.phase === "challenge" && (
                <>
                  <span className="text-zinc-500">·</span>
                  <span>
                    도전 {state.movesUsed}/
                    <span className="font-mono text-rose-300">{state.challengerBid}</span>
                  </span>
                </>
              )}
            </div>

            <TowerBoard
              state={state}
              isChallenger={!!isChallenger}
              selectedBlocks={selectedBlocks}
              onBlockClick={toggleBlockSelect}
              onMoveTo={onMove}
              onSubmitTower={onSubmitTower}
            />

            {state.phase === "bidding" && canBid && (
              <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3">
                <h3 className="mb-2 text-sm font-semibold text-amber-200">
                  선언 (범위 {state.optimalMoves} ~ {state.maxBid})
                </h3>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={bidInput}
                    onChange={(e) => setBidInput(e.target.value)}
                    min={state.optimalMoves}
                    max={state.maxBid}
                    className="w-24 rounded-md border border-white/10 bg-black/30 px-2 py-1 text-sm text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={onSubmitBid}
                    className="rounded-md bg-amber-500 px-3 py-1 text-xs font-semibold text-black hover:bg-amber-400"
                  >
                    선언
                  </button>
                  <button
                    type="button"
                    onClick={onPass}
                    className="rounded-md border border-white/10 bg-black/20 px-3 py-1 text-xs text-zinc-300 hover:bg-white/5"
                  >
                    포기
                  </button>
                </div>
              </div>
            )}

            {isChallenger && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/5 p-3">
                <h3 className="mb-2 text-sm font-semibold text-rose-200">도전 중</h3>
                <p className="mb-2 text-xs text-zinc-300">
                  타워 맨 위 블록을 다른 타워로 옮기거나, 블록을 여러 개 선택해 뒤집기, 완성된 타워를 클릭해 제출하세요.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onFlip}
                    disabled={selectedBlocks.length < 2}
                    className="rounded-md bg-rose-500 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
                  >
                    뒤집기 ({selectedBlocks.length}개 선택)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedBlocks([])}
                    className="rounded-md border border-white/10 bg-black/20 px-3 py-1 text-xs text-zinc-300 hover:bg-white/5"
                  >
                    선택 해제
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs">
              <h3 className="mb-2 uppercase tracking-widest text-zinc-400">이벤트 로그</h3>
              <ul className="flex max-h-40 flex-col gap-0.5 overflow-auto text-zinc-300">
                {log.slice(-20).map((l, i) => (
                  <li key={i} className="font-mono">
                    {l}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
              <h3 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">참가자</h3>
              <ul className="flex flex-col gap-1.5 text-xs">
                {state.players.map((p) => (
                  <li key={p.userId} className="flex items-center gap-2">
                    <span
                      className={`flex-1 ${
                        p.userId === currentUserId ? "font-semibold text-zinc-100" : "text-zinc-300"
                      }`}
                    >
                      {p.nickname}
                      {p.userId === state.challengerId && (
                        <span className="ml-1 rounded bg-rose-500/20 px-1 text-rose-300">도전</span>
                      )}
                      {p.passedThisRound && (
                        <span className="ml-1 rounded bg-zinc-500/20 px-1 text-zinc-400">포기</span>
                      )}
                    </span>
                    {p.currentBid > 0 && (
                      <span className="rounded bg-amber-500/20 px-1 text-amber-300">
                        {p.currentBid}
                      </span>
                    )}
                    <span className="font-mono text-cyan-300">{p.score}</span>
                    {!p.connected && <span className="text-red-400">⚠</span>}
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-300">
              <h3 className="mb-2 uppercase tracking-widest text-zinc-400">규칙</h3>
              <ul className="flex flex-col gap-1">
                <li>맨 위 블록은 숫자, 아래로 연산(+N/−N/×N/÷N).</li>
                <li>move: 타워 맨 위 블록 1개 이동 (1회).</li>
                <li>flip: 2개 이상 블록 선택 후 뒤집기 (1회).</li>
                <li>submit: 타워 클릭 → 선언 횟수 안에 target 완성 시 성공.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {status === "ended" && state?.winnerId && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-6">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl">
            <h2 className="mb-1 text-xl font-semibold text-zinc-50">🏆 승리</h2>
            <p className="text-xs text-zinc-400">
              {state.players.find((p) => p.userId === state.winnerId)?.nickname ?? "?"}
            </p>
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
      )}
    </div>
  );
}

function TowerBoard({
  state,
  isChallenger,
  selectedBlocks,
  onBlockClick,
  onMoveTo,
  onSubmitTower,
}: {
  state: StateView;
  isChallenger: boolean;
  selectedBlocks: Array<{ tower: number; index: number }>;
  onBlockClick: (tower: number, index: number) => void;
  onMoveTo: (from: number, to: number) => void;
  onSubmitTower: (towerIndex: number) => void;
}) {
  const [movingFrom, setMovingFrom] = useState<number | null>(null);
  const selectedSet = new Set(selectedBlocks.map((c) => `${c.tower}:${c.index}`));

  const onTowerTop = (towerIndex: number) => {
    if (!isChallenger) return;
    if (movingFrom === null) {
      // 맨 위 블록을 pick → 이동 대기 상태
      if (state.towers[towerIndex].length === 0) return;
      setMovingFrom(towerIndex);
    } else if (movingFrom === towerIndex) {
      setMovingFrom(null);
    } else {
      onMoveTo(movingFrom, towerIndex);
      setMovingFrom(null);
    }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="flex gap-2 overflow-x-auto">
        {state.towers.map((twIds, twIdx) => (
          <div key={twIdx} className="flex min-w-[80px] flex-col items-stretch gap-1">
            <button
              type="button"
              onClick={() => onTowerTop(twIdx)}
              disabled={!isChallenger}
              className={`rounded-md border px-2 py-1 text-[11px] font-mono transition ${
                movingFrom === twIdx
                  ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-100"
                  : "border-white/10 bg-black/20 text-zinc-400 hover:bg-white/5"
              } disabled:opacity-50`}
              title="맨 위 블록 이동 (한번 더 클릭해 대상 타워)"
            >
              T{twIdx}
            </button>
            <div className="flex flex-col gap-1">
              {twIds.length === 0 && (
                <div className="rounded-md border border-dashed border-white/10 py-6 text-center text-xs text-zinc-600">
                  빈 타워
                </div>
              )}
              {twIds.map((blockId, i) => {
                const b = state.blocks[String(blockId)];
                const label = b?.kind === "digit" ? String(b.value) : `${b?.op}${b?.value}`;
                const sel = selectedSet.has(`${twIdx}:${i}`);
                return (
                  <button
                    key={blockId}
                    type="button"
                    onClick={() => onBlockClick(twIdx, i)}
                    disabled={!isChallenger}
                    className={`rounded-md border px-2 py-2 text-center font-mono text-sm transition ${
                      sel
                        ? "border-rose-400/70 bg-rose-500/20 text-rose-100"
                        : b?.kind === "digit"
                          ? "border-cyan-400/40 bg-cyan-500/10 text-cyan-100"
                          : "border-amber-400/40 bg-amber-500/10 text-amber-100"
                    } disabled:opacity-50 hover:brightness-110`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => onSubmitTower(twIdx)}
              disabled={!isChallenger || twIds.length === 0}
              className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
            >
              제출
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
