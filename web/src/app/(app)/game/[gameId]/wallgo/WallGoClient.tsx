"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { Board, type BoardMode, type PieceView, type RegionView, type WallView } from "./Board";
import { ResultModal, type RankingEntry } from "./ResultModal";
import {
  cellKey,
  canPlaceWall,
  MOVE_SPEC,
  Orient,
  PieceKind,
  PIECE_KIND_LABEL,
  PLAYER_COLORS,
  reachableCells,
  wallKey,
} from "./logic";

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
  wallsPlaced: number;
  score: number;
};

type StateView = {
  phase: "waiting" | "setup" | "playing" | "ended" | string;
  boardSize: number;
  piecesPerPlayer: number;
  turnSeconds: number;
  expectedPlayers: number;
  setupIndex: number;
  currentPlayerIndex: number;
  turnIndex: number;
  turnStartedAt: number;
  turnDeadline: number;
  movedThisTurn: boolean;
  lastFromR: number;
  lastFromC: number;
  lastToR: number;
  lastToC: number;
  players: PlayerView[];
  pieces: PieceView[];
  walls: WallView[];
  winnerId: string;
};

type LogEntry = { id: number; text: string; tone: "info" | "good" | "bad" | "event" };

type FinalResult = {
  rankings: RankingEntry[];
  regions: RegionView[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

export function WallGoClient({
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
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());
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
            room = await client.joinOrCreate("wallgo", { gameId, token: accessToken });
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
            boardSize: number;
            piecesPerPlayer: number;
            turnSeconds: number;
            expectedPlayers: number;
            setupIndex: number;
            currentPlayerIndex: number;
            turnIndex: number;
            turnStartedAt: number;
            turnDeadline: number;
            movedThisTurn: boolean;
            lastFromR: number;
            lastFromC: number;
            lastToR: number;
            lastToC: number;
            winnerId: string;
            players?: Map<string, PlayerView>;
            pieces?: Iterable<PieceView>;
            walls?: Iterable<WallView>;
          };
          if (!s) return;

          const players: PlayerView[] = [];
          s.players?.forEach((p) =>
            players.push({
              userId: p.userId,
              nickname: p.nickname,
              sessionIndex: p.sessionIndex,
              connected: p.connected,
              wallsPlaced: p.wallsPlaced,
              score: p.score,
            }),
          );
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const pieces: PieceView[] = [];
          if (s.pieces) for (const p of s.pieces) pieces.push({ ...p });

          const walls: WallView[] = [];
          if (s.walls) for (const w of s.walls) walls.push({ ...w });

          setState({
            phase: s.phase,
            boardSize: s.boardSize,
            piecesPerPlayer: s.piecesPerPlayer,
            turnSeconds: s.turnSeconds,
            expectedPlayers: s.expectedPlayers,
            setupIndex: s.setupIndex,
            currentPlayerIndex: s.currentPlayerIndex,
            turnIndex: s.turnIndex,
            turnStartedAt: s.turnStartedAt,
            turnDeadline: s.turnDeadline,
            movedThisTurn: s.movedThisTurn,
            lastFromR: s.lastFromR,
            lastFromC: s.lastFromC,
            lastToR: s.lastToR,
            lastToC: s.lastToC,
            players,
            pieces,
            walls,
            winnerId: s.winnerId,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage(
          "turn",
          (msg: { reason: string; phase: string; currentUserId?: string }) => {
            if (msg.reason === "setup_started") pushLog("배치 단계 시작", "event");
            else if (msg.reason === "play_started") pushLog("플레이 단계 시작", "event");
            else if (msg.reason === "turn_started") {
              // 턴 시작 로그는 조용히 (너무 많아져서)
            }
            setSelectedPieceId(null);
          },
        );

        room.onMessage("action_rejected", (msg: { reason: string }) => {
          pushLog(`거부: ${msg.reason}`, "bad");
        });

        room.onMessage(
          "game_ended",
          (msg: {
            rankings: RankingEntry[];
            regions: RegionView[];
            pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
          }) => {
            pushLog("게임 종료", "event");
            setEndedAtMs(Date.now());
            setFinalResult({
              rankings: msg.rankings,
              regions: msg.regions,
              pointsAwarded: msg.pointsAwarded,
            });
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
        console.error("[wallgo] connect failed:", e);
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
  }, [gameId, accessToken, colyseusUrl, alreadyEnded]);

  const me = state?.players.find((p) => p.userId === currentUserId);
  const myIndex = me?.sessionIndex ?? -1;
  const isMyTurn = state ? state.currentPlayerIndex === myIndex : false;

  const wallsSet = useMemo(() => {
    const s = new Set<string>();
    if (!state) return s;
    for (const w of state.walls) s.add(wallKey(w.orient, w.r, w.c));
    return s;
  }, [state]);

  const occupiedSet = useMemo(() => {
    const s = new Set<string>();
    if (!state) return s;
    for (const p of state.pieces) if (p.r >= 0) s.add(cellKey(p.r, p.c));
    return s;
  }, [state]);

  const myPieces = useMemo(
    () => (state ? state.pieces.filter((p) => p.playerIndex === myIndex) : []),
    [state, myIndex],
  );

  const movableAny = useMemo(() => {
    if (!state || myIndex < 0) return false;
    for (const piece of myPieces) {
      const occ = new Set(occupiedSet);
      occ.delete(cellKey(piece.r, piece.c));
      const spec = MOVE_SPEC[piece.kind] ?? MOVE_SPEC.circle;
      const r = reachableCells(state.boardSize, wallsSet, occ, piece, spec);
      if (r.length > 0) return true;
    }
    return false;
  }, [state, myIndex, myPieces, wallsSet, occupiedSet]);

  const wallPlaceableAny = useMemo(() => {
    if (!state) return false;
    for (let r = 0; r < state.boardSize - 1; r++) {
      for (let c = 0; c < state.boardSize; c++) {
        if (canPlaceWall(state.boardSize, wallsSet, "h", r, c)) return true;
      }
    }
    for (let r = 0; r < state.boardSize; r++) {
      for (let c = 0; c < state.boardSize - 1; c++) {
        if (canPlaceWall(state.boardSize, wallsSet, "v", r, c)) return true;
      }
    }
    return false;
  }, [state, wallsSet]);

  const boardMode: BoardMode = useMemo(() => {
    if (!state) return { kind: "idle" };
    if (finalResult) return { kind: "ended", regions: finalResult.regions };
    if (state.phase === "setup" && isMyTurn)
      return { kind: "setup", myPlayerIndex: myIndex };
    if (state.phase === "playing" && isMyTurn && !state.movedThisTurn)
      return { kind: "move", myPlayerIndex: myIndex };
    if (state.phase === "playing" && isMyTurn && state.movedThisTurn)
      return { kind: "wall", myPlayerIndex: myIndex };
    return { kind: "idle" };
  }, [state, isMyTurn, myIndex, finalResult]);

  const timeLeftMs = state ? Math.max(0, state.turnDeadline - now) : 0;
  const totalTurnMs = state ? state.turnSeconds * 1000 : 30_000;
  const timePct = state && state.phase !== "ended" ? Math.min(100, (timeLeftMs / totalTurnMs) * 100) : 0;

  const handleCellClick = (r: number, c: number) => {
    if (!state) return;
    if (boardMode.kind === "setup") {
      roomRef.current?.send("place", { at: [r, c] });
      return;
    }
    if (boardMode.kind === "move" && selectedPieceId) {
      roomRef.current?.send("move", { pieceId: selectedPieceId, to: [r, c] });
      return;
    }
  };

  const handleWallClick = (orient: Orient, r: number, c: number) => {
    if (boardMode.kind !== "wall") return;
    roomRef.current?.send("wall", { orient, r, c });
  };

  const skipMove = () => roomRef.current?.send("skip", { kind: "move" });
  const skipWall = () => roomRef.current?.send("skip", { kind: "wall" });

  const currentPlayer = state?.players[state.currentPlayerIndex];
  const currentColor = PLAYER_COLORS[state?.currentPlayerIndex ?? 0];

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">벽바둑</h1>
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
              {state.phase === "playing" && (
                <>
                  {" · "}turn <span className="font-mono text-zinc-200">{state.turnIndex + 1}</span>
                </>
              )}
              {state.phase === "setup" && (
                <>
                  {" · "}배치 <span className="font-mono text-zinc-200">
                    {state.setupIndex + 1}/{state.expectedPlayers * state.piecesPerPlayer}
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
          벽바둑 서버에 접속 중…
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
        <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
          <section className="space-y-4">
            {state.phase !== "ended" && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <div className="flex items-center gap-2">
                    {currentPlayer && (
                      <>
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: currentColor?.piece ?? "#9ca3af" }}
                        />
                        <span className="font-medium text-zinc-200">
                          {currentPlayer.nickname}
                        </span>
                        <span className="text-zinc-500">
                          {isMyTurn
                            ? state.phase === "setup"
                              ? "— 당신이 말을 놓을 차례"
                              : !state.movedThisTurn
                                ? "— 이동할 차례"
                                : "— 벽을 세울 차례"
                            : "의 차례"}
                        </span>
                      </>
                    )}
                  </div>
                  <span className="font-mono">{(timeLeftMs / 1000).toFixed(1)}s</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/5">
                  <div
                    className={`h-full transition-all duration-200 ${
                      timePct > 40 ? "bg-cyan-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
                    }`}
                    style={{ width: `${timePct}%` }}
                  />
                </div>
              </div>
            )}

            <Board
              size={state.boardSize}
              pieces={state.pieces}
              walls={state.walls}
              mode={boardMode}
              selectedPieceId={selectedPieceId}
              onPickPiece={setSelectedPieceId}
              onCellClick={handleCellClick}
              onWallClick={handleWallClick}
              lastFrom={
                state.lastFromR >= 0 ? { r: state.lastFromR, c: state.lastFromC } : null
              }
              lastTo={
                state.lastToR >= 0 ? { r: state.lastToR, c: state.lastToC } : null
              }
            />

            {isMyTurn && state.phase === "playing" && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4 text-sm">
                {!state.movedThisTurn ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-zinc-300">
                      이동할 말을 선택한 뒤 하이라이트된 칸을 클릭하세요.
                    </span>
                    {!movableAny && (
                      <button
                        type="button"
                        onClick={skipMove}
                        className="rounded-md bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/30"
                      >
                        이동 불가 → 스킵
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-zinc-300">
                      설치할 벽의 경계선을 클릭하세요.
                    </span>
                    {!wallPlaceableAny && (
                      <button
                        type="button"
                        onClick={skipWall}
                        className="rounded-md bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/30"
                      >
                        벽 불가 → 스킵
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {isMyTurn && state.phase === "setup" && (() => {
              const placed = state.pieces.filter((p) => p.playerIndex === myIndex).length;
              const nextKind: PieceKind = placed === 0 ? "circle" : "square";
              const nextLabel = PIECE_KIND_LABEL[nextKind];
              const hint =
                nextKind === "circle"
                  ? "원형 말은 대각선 포함 8방향 1칸 이동"
                  : "사각형 말은 상하좌우 2칸 이동";
              return (
                <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4 text-sm text-zinc-300">
                  <div>
                    빈 칸을 클릭해 <span className="font-semibold text-amber-200">{nextLabel} 말</span>을 배치하세요 ({state.piecesPerPlayer}개 중 {placed}개 배치됨).
                  </div>
                  <div className="mt-1 text-xs text-zinc-500">{hint}</div>
                </div>
              );
            })()}
          </section>

          <aside className="space-y-4">
            <PlayerPanel
              players={state.players}
              currentIndex={state.currentPlayerIndex}
              currentUserId={currentUserId}
              phase={state.phase}
            />
            <LogPanel logs={logs} />
            <LegendPanel />
          </aside>
        </div>
      )}

      {finalResult && state && (
        <ResultModal
          rankings={finalResult.rankings}
          pointsAwarded={finalResult.pointsAwarded}
          currentUserId={currentUserId}
          gameDurationMs={(endedAtMs ?? gameStartedAt) - gameStartedAt}
          totalMoves={state.turnIndex + 1}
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
  currentIndex,
  currentUserId,
  phase,
}: {
  players: PlayerView[];
  currentIndex: number;
  currentUserId: string;
  phase: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">플레이어</h2>
      <ol className="space-y-1.5">
        {players.map((p) => {
          const color = PLAYER_COLORS[p.sessionIndex];
          const isMe = p.userId === currentUserId;
          const isCurrent = p.sessionIndex === currentIndex && phase !== "ended";
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded-md border px-2 py-1.5 text-sm ${
                isCurrent
                  ? "border-cyan-400/50 bg-cyan-500/5"
                  : "border-transparent"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-3.5 w-3.5 rounded-full"
                  style={{ backgroundColor: color?.piece ?? "#9ca3af" }}
                />
                <span className={`truncate ${isMe ? "font-semibold text-cyan-100" : "text-zinc-200"}`}>
                  {p.nickname}
                </span>
                {isMe && (
                  <span className="rounded bg-cyan-500/20 px-1 text-[10px] text-cyan-300">나</span>
                )}
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 text-[10px] text-red-300">끊김</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <span>벽 {p.wallsPlaced}</span>
                {phase === "ended" && (
                  <span className="font-mono text-zinc-100">{p.score}점</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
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

function LegendPanel() {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4 text-xs text-zinc-400">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">규칙 요약</h2>
      <ul className="list-disc space-y-1 pl-4">
        <li>말 2개: <span className="text-zinc-200">원형(●)</span>은 대각선 포함 8방향 1칸, <span className="text-zinc-200">사각형(■)</span>은 상하좌우 2칸</li>
        <li>턴마다 말 하나 이동 + 벽 하나 설치</li>
        <li>사각형은 2칸 이동 시 중간 칸의 말/벽이 통과를 막음</li>
        <li>모든 영역이 단색이 되면 게임 종료</li>
        <li>자기 색만 있는 영역의 칸 수 합계로 승부(영역은 상하좌우로만 연결)</li>
        <li>동점 시 벽을 적게 놓은 쪽이 승리</li>
      </ul>
    </div>
  );
}
