"use client";

import { useEffect, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

type PlayerView = {
  userId: string;
  nickname: string;
  score: number;
  position: number;
  connected: boolean;
  sessionIndex: number;
};

type BoardCellView = {
  index: number;
  type: string;
  subtype: string;
};

type StateView = {
  phase: string;
  round: number;
  maxRound: number;
  currentPlayerIdx: number;
  players: PlayerView[];
  board: BoardCellView[];
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

export function GameClient({
  gameId,
  roomId,
  accessToken,
  colyseusUrl,
  currentUserId,
  alreadyEnded,
}: Props) {
  const [status, setStatus] = useState<ConnStatus>(
    alreadyEnded ? "ended" : "connecting",
  );
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<StateView | null>(null);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (alreadyEnded) return;

    let cancelled = false;
    const client = new Client(colyseusUrl);

    (async () => {
      try {
        const room = await client.joinOrCreate("game", {
          gameId,
          token: accessToken,
        });
        if (cancelled) {
          room.leave(true);
          return;
        }
        roomRef.current = room;
        setStatus("connected");

        const syncView = () => {
          const s = room.state as unknown as {
            phase: string;
            round: number;
            maxRound: number;
            currentPlayerIdx: number;
            players: Map<string, PlayerView>;
            board: ArrayLike<BoardCellView> & Iterable<BoardCellView>;
          };
          const players: PlayerView[] = [];
          s.players.forEach((p, userId) => {
            players.push({
              userId,
              nickname: p.nickname,
              score: p.score,
              position: p.position,
              connected: p.connected,
              sessionIndex: p.sessionIndex,
            });
          });
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const board: BoardCellView[] = [];
          for (const c of s.board) {
            board.push({ index: c.index, type: c.type, subtype: c.subtype });
          }

          setState({
            phase: s.phase,
            round: s.round,
            maxRound: s.maxRound,
            currentPlayerIdx: s.currentPlayerIdx,
            players,
            board,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onError((code, message) => {
          setStatus("error");
          setError(`[${code}] ${message ?? "unknown"}`);
        });

        room.onLeave(() => {
          if (cancelled) return;
          setStatus("error");
          setError("서버와의 연결이 끊어졌습니다.");
        });
      } catch (e) {
        if (cancelled) return;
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

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-50">게임 중</h1>
          <p className="mt-1 text-sm text-zinc-400">
            gameId <code className="text-zinc-300">{gameId.slice(0, 8)}…</code> ·
            roomId <code className="text-zinc-300">{roomId.slice(0, 8)}…</code>
          </p>
        </div>
        <ConnectionBadge status={status} />
      </div>

      {status === "ended" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-300">
          이미 종료된 게임입니다.
        </div>
      )}

      {status === "error" && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300">
          <div className="font-medium text-red-200">연결 실패</div>
          <div className="mt-1 whitespace-pre-wrap">{error ?? "알 수 없는 오류"}</div>
        </div>
      )}

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          게임 서버에 접속 중…
        </div>
      )}

      {status === "connected" && state && (
        <div className="grid gap-6 md:grid-cols-[1fr_320px]">
          {/* 보드 디버그 뷰 */}
          <section className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-widest text-zinc-400">
              보드 ({state.board.length}칸)
            </h2>
            <ul className="grid grid-cols-6 gap-2 text-xs">
              {state.board.map((cell) => {
                const label = cellLabel(cell);
                const bg = cellBg(cell);
                const hasPlayer = state.players.some((p) => p.position === cell.index);
                return (
                  <li
                    key={cell.index}
                    className={`flex h-14 flex-col items-center justify-center rounded border ${bg} ${
                      hasPlayer ? "ring-1 ring-cyan-400" : ""
                    }`}
                  >
                    <span className="text-[10px] text-zinc-400">{cell.index}</span>
                    <span className="font-mono text-[11px] text-zinc-100">{label}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* 플레이어 리스트 */}
          <section className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-widest text-zinc-400">
                플레이어 ({state.players.length})
              </h2>
              <span className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-zinc-400">
                {state.phase} · R{state.round}/{state.maxRound}
              </span>
            </div>
            <ul className="space-y-2">
              {state.players.map((p) => {
                const isMe = p.userId === currentUserId;
                return (
                  <li
                    key={p.userId}
                    className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${
                      isMe
                        ? "bg-cyan-500/10 text-cyan-100"
                        : "bg-white/5 text-zinc-200"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{p.nickname}</span>
                      {isMe && (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                          나
                        </span>
                      )}
                      {!p.connected && (
                        <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-300">
                          끊김
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-xs text-zinc-400">
                      <span>pos {p.position}</span>
                      <span className="font-mono">{p.score}점</span>
                    </div>
                  </li>
                );
              })}
            </ul>

            <p className="mt-4 text-[11px] text-zinc-500">
              Phase 3 — 서버가 초기 상태만 뿌려주는 단계입니다. 주사위/턴은 Phase 4에서 추가됩니다.
            </p>
          </section>
        </div>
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
  return (
    <span className={`rounded-full px-3 py-1 text-xs font-medium ${cls}`}>
      {label}
    </span>
  );
}

function cellLabel(cell: BoardCellView): string {
  if (cell.type === "start") return "START";
  if (cell.type === "minigame") {
    const short: Record<string, string> = {
      deduction: "숫자",
      memory: "기억",
      math: "암산",
      pattern: "패턴",
      logic: "논리",
    };
    return short[cell.subtype] ?? "미니";
  }
  if (cell.type === "item") return "아이템";
  if (cell.type === "pvp") return "PvP";
  if (cell.type === "group") return "단체";
  if (cell.type === "bonus") return "보너스";
  if (cell.type === "penalty") return "패널티";
  if (cell.type === "event") return "이벤트";
  return cell.type;
}

function cellBg(cell: BoardCellView): string {
  const map: Record<string, string> = {
    start: "border-cyan-500/50 bg-cyan-500/10",
    minigame: "border-white/10 bg-zinc-800/50",
    item: "border-purple-500/30 bg-purple-500/10",
    pvp: "border-orange-500/30 bg-orange-500/10",
    group: "border-pink-500/30 bg-pink-500/10",
    bonus: "border-green-500/30 bg-green-500/10",
    penalty: "border-red-500/30 bg-red-500/10",
    event: "border-amber-500/30 bg-amber-500/10",
  };
  return map[cell.type] ?? "border-white/10";
}
