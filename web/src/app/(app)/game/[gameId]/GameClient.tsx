"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import {
  MinigameModal,
  type MinigameSessionView,
  type MinigameResultView,
} from "./MinigameModal";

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
  items: string[];
};

type BoardCellView = {
  index: number;
  type: string;
  subtype: string;
};

type StateView = {
  phase: "waiting" | "in_turn" | "in_minigame" | "ended" | string;
  round: number;
  maxRound: number;
  currentPlayerIdx: number;
  players: PlayerView[];
  board: BoardCellView[];
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

type TurnInfo = {
  userId: string;
  nickname: string;
  round: number;
  deadline: number; // epoch ms
};

type LogEntry = {
  id: number;
  text: string;
  tone: "info" | "good" | "bad" | "event";
};

type RankingEntry = {
  userId: string;
  nickname: string;
  rank: number;
  finalScore: number;
  expGained: number;
};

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
  const [turn, setTurn] = useState<TurnInfo | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [rankings, setRankings] = useState<RankingEntry[] | null>(null);
  const [lastDice, setLastDice] = useState<number | null>(null);
  const [minigame, setMinigame] = useState<MinigameSessionView | null>(null);
  const [minigameResult, setMinigameResult] = useState<MinigameResultView | null>(null);
  const roomRef = useRef<Room | null>(null);
  const logIdRef = useRef(0);
  const rolledThisTurnRef = useRef(false);

  const pushLog = (text: string, tone: LogEntry["tone"] = "info") => {
    const id = ++logIdRef.current;
    setLogs((prev) => {
      const next = [{ id, text, tone }, ...prev];
      return next.slice(0, 30);
    });
  };

  // 턴 타이머용 now 업데이트
  useEffect(() => {
    if (status !== "connected") return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [status]);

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
            players?: Map<string, PlayerView & { items: { toArray?: () => string[] } | string[] }>;
            board?: ArrayLike<BoardCellView> & Iterable<BoardCellView>;
          };
          // 두 번째 접속자는 join 직후 state 전체가 populate되기 전에
          // onStateChange가 호출되는 경우가 있다. players/board가 아직 없으면 skip.
          if (!s || !s.players || !s.board) return;
          const players: PlayerView[] = [];
          s.players.forEach((p, userId) => {
            const itemsRaw = (p as unknown as { items: unknown }).items;
            const items = Array.isArray(itemsRaw)
              ? (itemsRaw as string[])
              : itemsRaw && typeof (itemsRaw as { toArray?: () => string[] }).toArray === "function"
                ? (itemsRaw as { toArray: () => string[] }).toArray()
                : [];
            players.push({
              userId,
              nickname: p.nickname,
              score: p.score,
              position: p.position,
              connected: p.connected,
              sessionIndex: p.sessionIndex,
              items,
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

        room.onMessage("turn_started", (msg: TurnInfo) => {
          setTurn(msg);
          setLastDice(null);
          rolledThisTurnRef.current = false;
          pushLog(`R${msg.round} — ${msg.nickname} 턴`, "info");
        });

        room.onMessage(
          "dice_rolled",
          (msg: { userId: string; nickname: string; dice: number; fromPos: number; toPos: number; auto: boolean }) => {
            setLastDice(msg.dice);
            pushLog(
              `${msg.nickname} 주사위 ${msg.dice}${msg.auto ? " (자동)" : ""} · ${msg.fromPos}→${msg.toPos}`,
              "info",
            );
          },
        );

        room.onMessage(
          "cell_resolved",
          (msg: {
            userId: string;
            nickname: string;
            position: number;
            cellType: string;
            cellSubtype: string;
            passBonus: number;
            effect: { kind: string; delta: number; message: string; itemCode?: string };
            newScore: number;
          }) => {
            if (msg.passBonus > 0) {
              pushLog(`${msg.nickname} 시작 칸 통과 +${msg.passBonus}`, "good");
            }
            const tone: LogEntry["tone"] =
              msg.effect.delta > 0
                ? "good"
                : msg.effect.delta < 0
                  ? "bad"
                  : msg.effect.kind === "event"
                    ? "event"
                    : "info";
            pushLog(`${msg.nickname} · ${msg.effect.message}`, tone);
          },
        );

        room.onMessage("minigame_started", (msg: MinigameSessionView) => {
          setMinigame(msg);
          setMinigameResult(null);
          pushLog(`미니게임 시작 — ${msg.type}`, "event");
        });

        room.onMessage("minigame_result", (msg: MinigameResultView) => {
          setMinigameResult(msg);
          for (const r of msg.results) {
            const tone: LogEntry["tone"] = r.correct ? "good" : "bad";
            pushLog(
              `${r.nickname} · ${r.correct ? "정답" : "오답"}${r.score > 0 ? ` +${r.score}` : ""}`,
              tone,
            );
          }
          // 서버가 POST_MINIGAME_MS(1.8s) 뒤 다음 턴을 시작함. 그 전에 모달 닫기.
          setTimeout(() => {
            setMinigame(null);
            setMinigameResult(null);
          }, 1600);
        });

        room.onMessage("game_end", (msg: { rankings: RankingEntry[] }) => {
          setRankings(msg.rankings);
          pushLog("게임 종료", "event");
        });

        room.onError((code, message) => {
          setStatus("error");
          setError(`[${code}] ${message ?? "unknown"}`);
        });

        room.onLeave(() => {
          if (cancelled) return;
          if (rankings) return; // 정상 종료 후 leave는 무시
          setStatus("error");
          setError("서버와의 연결이 끊어졌습니다.");
        });
      } catch (e) {
        if (cancelled) return;
        console.error("[game] connect/sync failed:", e);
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
    // rankings는 참조만 하지 의존성 아님 — eslint 경고 무시 의도
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, accessToken, colyseusUrl, alreadyEnded]);

  const sendRoll = () => {
    if (rolledThisTurnRef.current) return;
    const room = roomRef.current;
    if (!room) return;
    rolledThisTurnRef.current = true;
    room.send("roll_dice", {});
  };

  const sendMinigameAnswer = (answer: unknown) => {
    const room = roomRef.current;
    if (!room) return;
    room.send("minigame_answer", { answer });
  };

  const myTurn = turn?.userId === currentUserId && state?.phase === "in_turn";
  const timeLeftMs = turn ? Math.max(0, turn.deadline - now) : 0;
  const totalMs = 3000;
  const timePct = turn ? Math.min(100, (timeLeftMs / totalMs) * 100) : 0;

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-6 py-6">
      <GameHeader
        roomId={roomId}
        gameId={gameId}
        status={status}
        state={state}
        turn={turn}
      />

      {status === "ended" && !rankings && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-300">
          이미 종료된 게임입니다.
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

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          게임 서버에 접속 중…
        </div>
      )}

      {status === "connected" && state && (
        <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
          <section className="space-y-4">
            <Board state={state} currentUserId={currentUserId} />
            <TurnControls
              myTurn={myTurn}
              onRoll={sendRoll}
              lastDice={lastDice}
              timePct={timePct}
              timeLeftMs={timeLeftMs}
              turn={turn}
            />
          </section>

          <aside className="space-y-4">
            <PlayerList state={state} turnUserId={turn?.userId} currentUserId={currentUserId} />
            <LogPanel logs={logs} />
          </aside>
        </div>
      )}

      {minigame && !rankings && (
        <MinigameModal
          session={minigame}
          result={minigameResult}
          currentUserId={currentUserId}
          onSubmit={sendMinigameAnswer}
          now={now}
        />
      )}

      {rankings && <ResultModal rankings={rankings} currentUserId={currentUserId} />}
    </div>
  );
}

// ---------- 헤더 ----------

function GameHeader({
  roomId,
  gameId,
  status,
  state,
  turn,
}: {
  roomId: string;
  gameId: string;
  status: ConnStatus;
  state: StateView | null;
  turn: TurnInfo | null;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold text-zinc-50">게임</h1>
          <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
            {gameId.slice(0, 8)}
          </span>
          <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
            room {roomId.slice(0, 8)}
          </span>
        </div>
        {state && (
          <p className="mt-1 text-sm text-zinc-400">
            Round <span className="font-mono text-zinc-200">{state.round}</span> /{" "}
            {state.maxRound} · phase{" "}
            <span className="font-mono text-zinc-200">{state.phase}</span>
            {turn && (
              <>
                {" · 현재 턴 "}
                <span className="text-cyan-300">{turn.nickname}</span>
              </>
            )}
          </p>
        )}
      </div>
      <ConnectionBadge status={status} />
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

// ---------- 보드 (외곽 순환형 7x7 중 외곽 24칸) ----------

const BOARD_SIDE = 7;

function posToCoord(pos: number): { row: number; col: number } {
  // 상단(row=0) col 0→6: pos 0~6
  if (pos <= 6) return { row: 0, col: pos };
  // 우측(col=6) row 1→5: pos 7~11
  if (pos <= 11) return { row: pos - 6, col: BOARD_SIDE - 1 };
  // 하단(row=6) col 6→0: pos 12~18
  if (pos <= 18) return { row: BOARD_SIDE - 1, col: BOARD_SIDE - 1 - (pos - 12) };
  // 좌측(col=0) row 5→1: pos 19~23
  return { row: BOARD_SIDE - 1 - (pos - 18), col: 0 };
}

function coordToPos(row: number, col: number): number | null {
  if (row === 0) return col;
  if (col === BOARD_SIDE - 1) return 6 + row;
  if (row === BOARD_SIDE - 1) return 12 + (BOARD_SIDE - 1 - col);
  if (col === 0) return 18 + (BOARD_SIDE - 1 - row);
  return null;
}

function Board({ state, currentUserId }: { state: StateView; currentUserId: string }) {
  // position 역인덱스
  const byPos = new Map<number, PlayerView[]>();
  for (const p of state.players) {
    const arr = byPos.get(p.position) ?? [];
    arr.push(p);
    byPos.set(p.position, arr);
  }

  const cells: React.ReactNode[] = [];
  for (let row = 0; row < BOARD_SIDE; row++) {
    for (let col = 0; col < BOARD_SIDE; col++) {
      const pos = coordToPos(row, col);
      if (pos == null) {
        // 중앙: 첫 중앙 칸에 라운드 표시, 나머지는 공백
        if (row === 1 && col === 1) {
          cells.push(
            <div
              key={`${row}-${col}`}
              className="col-span-5 row-span-5 flex flex-col items-center justify-center rounded-xl border border-white/5 bg-zinc-900/40"
            >
              <div className="text-xs uppercase tracking-widest text-zinc-500">Round</div>
              <div className="my-1 font-mono text-5xl font-bold text-zinc-100">
                {state.round}
              </div>
              <div className="text-xs text-zinc-500">/ {state.maxRound}</div>
            </div>,
          );
        }
        // 중앙 5x5 range (row 1~5, col 1~5): 첫 셀 외엔 그리지 않음 (col-span으로 덮임)
        continue;
      }

      const cell = state.board[pos];
      if (!cell) continue;
      const players = byPos.get(pos) ?? [];
      cells.push(
        <BoardCellBox
          key={`${row}-${col}`}
          cell={cell}
          players={players}
          currentUserId={currentUserId}
        />,
      );
    }
  }

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div
        className="grid aspect-square w-full gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${BOARD_SIDE}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${BOARD_SIDE}, minmax(0, 1fr))`,
        }}
      >
        {cells}
      </div>
    </div>
  );
}

function BoardCellBox({
  cell,
  players,
  currentUserId,
}: {
  cell: BoardCellView;
  players: PlayerView[];
  currentUserId: string;
}) {
  const { label, cls } = cellStyle(cell);
  return (
    <div
      className={`relative flex flex-col items-center justify-start overflow-hidden rounded-md border p-1 text-[10px] ${cls}`}
    >
      <div className="opacity-50">{cell.index}</div>
      <div className="font-medium text-zinc-100">{label}</div>

      {players.length > 0 && (
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap justify-center gap-0.5 p-0.5">
          {players.map((p) => {
            const isMe = p.userId === currentUserId;
            return (
              <div
                key={p.userId}
                title={p.nickname}
                className={`flex h-5 min-w-5 items-center justify-center rounded-full border px-1 text-[9px] font-semibold transition ${
                  isMe
                    ? "border-cyan-400 bg-cyan-500 text-black"
                    : "border-white/20 bg-black/60 text-zinc-100"
                } ${!p.connected ? "opacity-50" : ""}`}
              >
                {p.nickname.slice(0, 2).toUpperCase()}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function cellStyle(cell: BoardCellView): { label: string; cls: string } {
  if (cell.type === "start") {
    return { label: "START", cls: "border-cyan-500/50 bg-cyan-500/10" };
  }
  if (cell.type === "minigame") {
    const short: Record<string, string> = {
      deduction: "숫자",
      memory: "기억",
      math: "암산",
      pattern: "패턴",
      logic: "논리",
    };
    return {
      label: short[cell.subtype] ?? "미니",
      cls: "border-white/10 bg-zinc-800/50",
    };
  }
  const map: Record<string, { label: string; cls: string }> = {
    item: { label: "아이템", cls: "border-purple-500/40 bg-purple-500/10" },
    pvp: { label: "PvP", cls: "border-orange-500/40 bg-orange-500/10" },
    group: { label: "단체", cls: "border-pink-500/40 bg-pink-500/10" },
    bonus: { label: "보너스", cls: "border-green-500/40 bg-green-500/10" },
    penalty: { label: "패널티", cls: "border-red-500/40 bg-red-500/10" },
    event: { label: "이벤트", cls: "border-amber-500/40 bg-amber-500/10" },
  };
  return map[cell.type] ?? { label: cell.type, cls: "border-white/10" };
}

// ---------- 턴 컨트롤 (주사위 버튼 + 타이머) ----------

function TurnControls({
  myTurn,
  onRoll,
  lastDice,
  timePct,
  timeLeftMs,
  turn,
}: {
  myTurn: boolean;
  onRoll: () => void;
  lastDice: number | null;
  timePct: number;
  timeLeftMs: number;
  turn: TurnInfo | null;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          {turn ? (
            <>
              <div className="text-xs uppercase tracking-widest text-zinc-500">
                현재 턴
              </div>
              <div className="truncate text-lg font-semibold text-zinc-100">
                {turn.nickname}
              </div>
            </>
          ) : (
            <div className="text-sm text-zinc-500">대기 중…</div>
          )}
        </div>

        <div className="flex items-center gap-3">
          {lastDice != null && (
            <div className="flex h-10 w-10 items-center justify-center rounded-md border border-white/20 bg-black/40 text-xl font-bold text-zinc-100">
              {lastDice}
            </div>
          )}
          <button
            type="button"
            onClick={onRoll}
            disabled={!myTurn}
            className={`rounded-md px-5 py-2 text-sm font-semibold transition ${
              myTurn
                ? "bg-cyan-500 text-black hover:bg-cyan-400"
                : "cursor-not-allowed bg-white/5 text-zinc-500"
            }`}
          >
            🎲 주사위 굴림
          </button>
        </div>
      </div>

      {turn && (
        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/5">
            <div
              className={`h-full transition-all duration-100 ${
                timePct > 40 ? "bg-cyan-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
              }`}
              style={{ width: `${timePct}%` }}
            />
          </div>
          <div className="mt-1 text-right text-[11px] text-zinc-500">
            남은 시간 {(timeLeftMs / 1000).toFixed(1)}s
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 플레이어 리스트 ----------

function PlayerList({
  state,
  turnUserId,
  currentUserId,
}: {
  state: StateView;
  turnUserId?: string;
  currentUserId: string;
}) {
  const ranked = state.players.slice().sort((a, b) => b.score - a.score);
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-widest text-zinc-400">
        플레이어 ({state.players.length})
      </h2>
      <ol className="space-y-1.5">
        {ranked.map((p, idx) => {
          const isMe = p.userId === currentUserId;
          const isTurn = p.userId === turnUserId;
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded-md px-2 py-1.5 text-sm transition ${
                isTurn
                  ? "bg-cyan-500/15 text-cyan-100 ring-1 ring-cyan-400/50"
                  : isMe
                    ? "bg-white/5 text-zinc-100"
                    : "text-zinc-200"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-5 text-right font-mono text-xs text-zinc-500">
                  {idx + 1}
                </span>
                <span className="truncate font-medium">{p.nickname}</span>
                {isMe && (
                  <span className="rounded bg-cyan-500/20 px-1 py-0 text-[10px] text-cyan-300">
                    나
                  </span>
                )}
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 py-0 text-[10px] text-red-300">
                    끊김
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                {p.items.length > 0 && (
                  <span className="rounded bg-purple-500/20 px-1.5 py-0 text-[10px] text-purple-200">
                    🎁 {p.items.length}
                  </span>
                )}
                <span>pos {p.position}</span>
                <span className="font-mono text-zinc-100">{p.score}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------- 이벤트 로그 ----------

function LogPanel({ logs }: { logs: LogEntry[] }) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-widest text-zinc-400">
        이벤트 로그
      </h2>
      {logs.length === 0 ? (
        <p className="text-xs text-zinc-500">아직 이벤트가 없습니다.</p>
      ) : (
        <ul className="max-h-72 space-y-1 overflow-y-auto text-xs">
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

// ---------- 결과 모달 ----------

function ResultModal({
  rankings,
  currentUserId,
}: {
  rankings: RankingEntry[];
  currentUserId: string;
}) {
  const me = rankings.find((r) => r.userId === currentUserId);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-950 p-6 shadow-2xl">
        <h2 className="mb-1 text-sm uppercase tracking-widest text-cyan-400">최종 결과</h2>
        <h1 className="mb-4 text-2xl font-bold text-zinc-50">
          {rankings[0]?.nickname ?? "—"} 우승!
        </h1>

        <ol className="mb-5 space-y-1.5">
          {rankings.map((r) => {
            const isMe = r.userId === currentUserId;
            return (
              <li
                key={r.userId}
                className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${
                  isMe ? "bg-cyan-500/10 text-cyan-100" : "bg-white/5 text-zinc-200"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="w-5 text-right font-mono text-zinc-500">{r.rank}</span>
                  <span className="font-medium">{r.nickname}</span>
                  {isMe && (
                    <span className="rounded bg-cyan-500/20 px-1 py-0 text-[10px] text-cyan-300">
                      나
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-zinc-400">
                  <span className="font-mono text-zinc-100">{r.finalScore}점</span>
                  <span>+{r.expGained} EXP</span>
                </div>
              </li>
            );
          })}
        </ol>

        {me && (
          <p className="mb-5 rounded-md bg-white/5 px-3 py-2 text-xs text-zinc-300">
            당신은 {me.rank}위 · {me.finalScore}점 · +{me.expGained} EXP
          </p>
        )}

        <Link
          href="/lobby"
          className="block w-full rounded-md bg-cyan-500 py-2 text-center font-semibold text-black transition hover:bg-cyan-400"
        >
          로비로 돌아가기
        </Link>
      </div>
    </div>
  );
}
