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
  turnOrder: number;
  r: number;
  c: number;
  top: string;
  bottom: string;
  north: string;
  south: string;
  east: string;
  west: string;
  exileCount: number;
  penaltyApplied: boolean;
  connected: boolean;
  finished: boolean;
  rank: number;
};

type ChoiceKind =
  | "none"
  | "color_change"
  | "move_other"
  | "move_other_yellow"
  | "exile_destination";

type StateView = {
  phase: "waiting" | "setup" | "playing" | "ended" | string;
  boardSize: number;
  goalR: number;
  goalC: number;
  cells: string[];
  currentRound: number;
  maxRounds: number;
  currentPlayerId: string;
  turnDeadline: number;
  turnSeconds: number;
  movesThisTurn: number;
  maxMovesPerTurn: number;
  revealedRules: number[];
  enabledRules: number[];
  revealOrder: number[];
  winnerId: string;
  endReason: string;
  players: PlayerView[];
  playerOrder: string[];
  pendingChoice: ChoiceKind;
  pendingChoicePlayerId: string;
  choiceColors: string[];
  choiceTargets: string[];
  choiceCells: number[];
  choiceDeadline: number;
};

type FinalResult = {
  reason: "goal" | "max_rounds" | "forfeit";
  winnerId: string | null;
  rankings: Array<{
    userId: string;
    rank: number;
    finished: boolean;
    exileCount: number;
    penaltyApplied: boolean;
  }>;
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

type ServerState = {
  phase: string;
  boardSize: number;
  goalR: number;
  goalC: number;
  cells: { toArray(): string[] };
  currentRound: number;
  maxRounds: number;
  currentPlayerId: string;
  turnDeadline: number;
  turnSeconds: number;
  movesThisTurn: number;
  maxMovesPerTurn: number;
  revealedRules: { toArray(): number[] };
  enabledRules: { toArray(): number[] };
  revealOrder: { toArray(): number[] };
  winnerId: string;
  endReason: string;
  players: { forEach(cb: (p: PlayerView, k: string) => void): void };
  playerOrder: { toArray(): string[] };
  pendingChoice: string;
  pendingChoicePlayerId: string;
  choiceColors: { toArray(): string[] };
  choiceTargets: { toArray(): string[] };
  choiceCells: { toArray(): number[] };
  choiceDeadline: number;
};

const HIDDEN_RULE_DESCRIPTIONS: Record<number, { title: string; body: string }> = {
  1: {
    title: "흰색 추방",
    body: "큐브 윗면이 흰색이 되거나 흰색 칸에 도착하면 추방 표식 1개를 획득하고 출발 구역으로 이동한다.",
  },
  2: {
    title: "추방 표식 3개 페널티",
    body: "추방 표식을 3개 받은 최초 2명은 종료 시 포인트가 차감된다.",
  },
  3: {
    title: "밀어내기 연쇄 제한",
    body: "다른 말에 의해 밀려난 말은 연쇄 이동 효과를 발생시키지 않는다. 단 흰색 추방은 예외.",
  },
  4: {
    title: "주변 색상 확인",
    body: "자신의 말 주변 3×3에 윗면 색상이 하나도 없다면 색상을 변경해야 한다.",
  },
  5: {
    title: "윗면 색상 변경",
    body: "주변 3×3 영역에 존재하는 색 중 하나로 변경한다.",
  },
  6: {
    title: "같은 색상의 다른 말 이동",
    body: "주변 3×3에 내 윗면 색이 3개 이상 있으면 같은 색을 가진 다른 말 하나를 한 칸 이동시킨다.",
  },
  7: {
    title: "노란색 특별 이동",
    body: "내 윗면이 노란색이고 3×3에 노란색이 3개 이상이면 아무 말이나 선택해 한 칸 이동시킬 수 있다.",
  },
  8: {
    title: "추가 이동",
    body: "자신의 말 주변 가로/세로/대각선으로 같은 색이 일직선 3개 연속이면 추가 이동 1회.",
  },
};

const COLOR_HEX: Record<string, string> = {
  red: "#e23b3b",
  yellow: "#f9d12b",
  blue: "#2b7cf1",
  green: "#2dbf6b",
  purple: "#9b5bff",
  white: "#f1f1f1",
  goal: "#111",
};

function snapshot(s: ServerState): StateView {
  const players: PlayerView[] = [];
  s.players.forEach((p: PlayerView) => {
    players.push({ ...p });
  });
  const pendingChoice = (s.pendingChoice as ChoiceKind) ?? "none";
  return {
    phase: s.phase,
    boardSize: s.boardSize,
    goalR: s.goalR,
    goalC: s.goalC,
    cells: s.cells.toArray(),
    currentRound: s.currentRound,
    maxRounds: s.maxRounds,
    currentPlayerId: s.currentPlayerId,
    turnDeadline: s.turnDeadline,
    turnSeconds: s.turnSeconds,
    movesThisTurn: s.movesThisTurn,
    maxMovesPerTurn: s.maxMovesPerTurn,
    revealedRules: s.revealedRules.toArray(),
    enabledRules: s.enabledRules.toArray(),
    revealOrder: s.revealOrder.toArray(),
    winnerId: s.winnerId,
    endReason: s.endReason,
    players,
    playerOrder: s.playerOrder.toArray(),
    pendingChoice,
    pendingChoicePlayerId: s.pendingChoicePlayerId ?? "",
    choiceColors: s.choiceColors?.toArray() ?? [],
    choiceTargets: s.choiceTargets?.toArray() ?? [],
    choiceCells: s.choiceCells?.toArray() ?? [],
    choiceDeadline: s.choiceDeadline ?? 0,
  };
}

type Dir = "up" | "down" | "left" | "right";

export function UnknownClient({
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
  const [result, setResult] = useState<FinalResult | null>(null);
  const [now, setNow] = useState(Date.now());
  const [log, setLog] = useState<string[]>([]);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (alreadyEnded) return;
    let cancelled = false;
    const client = new Client(colyseusUrl);

    (async () => {
      try {
        const room: Room = await joinOrReconnect(client, gameId, "unknown", {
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
        room.onMessage("exiled", (m: { userId: string; to: { r: number; c: number } }) => {
          setLog((l) => [...l, `${m.userId.slice(0, 8)} 추방 → (${m.to.r},${m.to.c})`]);
        });
        room.onMessage("color_changed", (m: { userId: string; to: string }) => {
          setLog((l) => [...l, `${m.userId.slice(0, 8)} 색상 변경 → ${m.to}`]);
        });
        room.onMessage(
          "moved_other",
          (m: { byUserId: string; targetUserId: string; dir: Dir }) => {
            setLog((l) => [...l, `${m.byUserId.slice(0, 8)} → ${m.targetUserId.slice(0, 8)} ${m.dir}`]);
          },
        );
        room.onMessage("extra_move", () => {
          setLog((l) => [...l, "추가 이동 획득"]);
        });
        room.onMessage(
          "rule_revealed",
          (m: { ruleNumber: number; round: number }) => {
            setLog((l) => [...l, `R${m.round} 공개: 히든 룰 ${m.ruleNumber}`]);
          },
        );
        room.onMessage("game_ended", (msg: FinalResult) => {
          clearReconnectionToken(gameId);
          setResult(msg);
          setStatus("ended");
        });
        room.onMessage("move_blocked", (m: { reason: string }) => {
          setError(`이동 불가: ${m.reason}`);
          setTimeout(() => setError(null), 2000);
        });
        room.onLeave(() => setStatus("ended"));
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

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const me = useMemo(
    () => state?.players.find((p) => p.userId === currentUserId),
    [state, currentUserId],
  );
  const isMyTurn = state?.currentPlayerId === currentUserId && state.phase === "playing";
  const remainingSec = Math.max(0, Math.ceil(((state?.turnDeadline ?? 0) - now) / 1000));

  const pendingKind = (state?.pendingChoice ?? "none") as ChoiceKind;
  const isMyChoice =
    pendingKind !== "none" &&
    state?.pendingChoicePlayerId === currentUserId &&
    state.phase === "playing";
  const choiceRemainingSec = isMyChoice
    ? Math.max(0, Math.ceil(((state?.choiceDeadline ?? 0) - now) / 1000))
    : 0;

  const onMove = (dir: Dir) => {
    if (!isMyTurn) return;
    if (pendingKind !== "none") return;
    roomRef.current?.send("move", { direction: dir });
  };

  const onChoose = (value: string | number) => {
    if (!isMyChoice) return;
    roomRef.current?.send("choose", { value });
  };

  const size = state?.boardSize ?? 5;
  const highlightCells =
    isMyChoice && pendingKind === "exile_destination" ? state?.choiceCells ?? [] : [];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <GameHeader
        gameType="unknown_v1"
        gameIdShort={gameId.slice(0, 6)}
        statusLine={
          state && (
            <>
              {state.players.length}인 개인전 · 보드 {size}×{size} · 중앙 골인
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
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-300">
              <span>
                R <span className="font-mono text-zinc-100">{state.currentRound}</span>/
                <span className="font-mono text-zinc-500">{state.maxRounds}</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                현재 턴{" "}
                <span
                  className="font-semibold"
                  style={{
                    color:
                      COLOR_HEX[
                        state.players.find((p) => p.userId === state.currentPlayerId)?.top ?? "white"
                      ],
                  }}
                >
                  {state.players.find((p) => p.userId === state.currentPlayerId)?.nickname ?? "—"}
                </span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                남은 시간 <span className="font-mono text-amber-300">{remainingSec}s</span>
              </span>
              <span className="text-zinc-500">·</span>
              <span>
                이동 <span className="font-mono">{state.movesThisTurn}</span>/
                <span className="font-mono text-zinc-500">{state.maxMovesPerTurn}</span>
              </span>
            </div>

            <UnknownBoard
              state={state}
              highlightCells={highlightCells}
              onCellClick={isMyChoice && pendingKind === "exile_destination" ? onChoose : undefined}
            />

            {pendingKind !== "none" && (
              <ChoicePrompt
                state={state}
                pendingKind={pendingKind}
                isMyChoice={isMyChoice}
                remainingSec={choiceRemainingSec}
                onChoose={onChoose}
              />
            )}

            {/* 이동 버튼 */}
            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
              <h3 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">이동</h3>
              {isMyTurn && pendingKind === "none" ? (
                <div className="grid w-40 grid-cols-3 gap-1">
                  <div />
                  <MoveBtn label="↑" onClick={() => onMove("up")} />
                  <div />
                  <MoveBtn label="←" onClick={() => onMove("left")} />
                  <div className="rounded bg-black/40" />
                  <MoveBtn label="→" onClick={() => onMove("right")} />
                  <div />
                  <MoveBtn label="↓" onClick={() => onMove("down")} />
                  <div />
                </div>
              ) : (
                <p className="text-xs text-zinc-400">
                  {pendingKind !== "none" ? "선택 대기 중…" : "다른 플레이어 턴"}
                </p>
              )}
            </div>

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
                      className="inline-block h-4 w-4 rounded border border-black/30"
                      style={{ background: COLOR_HEX[p.top] ?? "#aaa" }}
                    />
                    <span
                      className={`flex-1 ${
                        p.userId === currentUserId ? "font-semibold text-zinc-100" : "text-zinc-300"
                      }`}
                    >
                      {p.nickname}
                      {p.userId === state.currentPlayerId && (
                        <span className="ml-1 rounded bg-amber-500/20 px-1 text-amber-300">턴</span>
                      )}
                    </span>
                    <span className="text-zinc-500">
                      ({p.r},{p.c})
                    </span>
                    {p.exileCount > 0 && (
                      <span className="rounded bg-red-500/20 px-1 text-red-300">✕{p.exileCount}</span>
                    )}
                    {!p.connected && <span className="text-red-400">⚠</span>}
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
              <h3 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">히든 룰</h3>
              <ul className="flex flex-col gap-1 text-xs">
                {state.revealOrder.map((rn) => {
                  const revealed = state.revealedRules.includes(rn);
                  const d = HIDDEN_RULE_DESCRIPTIONS[rn];
                  return (
                    <li
                      key={rn}
                      className={`rounded-md border px-2 py-1 ${
                        revealed
                          ? "border-cyan-400/30 bg-cyan-500/5 text-cyan-200"
                          : "border-white/10 bg-black/20 text-zinc-500"
                      }`}
                    >
                      <div className="font-semibold">
                        #{rn} · {revealed ? d.title : "???"}
                      </div>
                      {revealed && <div className="mt-0.5 text-zinc-300">{d.body}</div>}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      )}

      {status === "ended" && result && (
        <FinalModal result={result} state={state} currentUserId={currentUserId} />
      )}
    </div>
  );
}

function MoveBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-white/10 bg-teal-500/20 py-2 text-sm font-semibold text-teal-100 transition hover:bg-teal-500/30"
    >
      {label}
    </button>
  );
}

function UnknownBoard({
  state,
  highlightCells,
  onCellClick,
}: {
  state: StateView;
  highlightCells?: number[];
  onCellClick?: (flatIndex: number) => void;
}) {
  const { boardSize: size, cells, goalR, goalC, players } = state;
  const cell = 44;
  const pad = 8;
  const width = pad * 2 + cell * size;
  const highlightSet = new Set(highlightCells ?? []);

  const colorAt = (r: number, c: number): string => {
    return cells[r * size + c] ?? "white";
  };

  return (
    <div className="overflow-auto rounded-xl border border-white/10 bg-zinc-900/40 p-2">
      <svg
        viewBox={`0 0 ${width} ${width}`}
        className="block w-full max-w-[500px]"
      >
        {/* 셀 */}
        {Array.from({ length: size }).map((_, r) =>
          Array.from({ length: size }).map((__, c) => {
            const color = colorAt(r, c);
            const isGoal = r === goalR && c === goalC;
            const flatIndex = r * size + c;
            const highlighted = highlightSet.has(flatIndex);
            return (
              <g
                key={`${r}-${c}`}
                onClick={highlighted && onCellClick ? () => onCellClick(flatIndex) : undefined}
                style={highlighted && onCellClick ? { cursor: "pointer" } : undefined}
              >
                <rect
                  x={pad + c * cell}
                  y={pad + r * cell}
                  width={cell}
                  height={cell}
                  fill={isGoal ? "#1a1a1a" : COLOR_HEX[color] ?? "#888"}
                  stroke="#0008"
                  strokeWidth={1}
                />
                {isGoal && (
                  <text
                    x={pad + c * cell + cell / 2}
                    y={pad + r * cell + cell / 2 + 4}
                    textAnchor="middle"
                    fontSize={16}
                    fill="#f9d12b"
                  >
                    ★
                  </text>
                )}
                {highlighted && (
                  <rect
                    x={pad + c * cell + 2}
                    y={pad + r * cell + 2}
                    width={cell - 4}
                    height={cell - 4}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={3}
                    strokeDasharray="4 2"
                    rx={3}
                    className="animate-pulse"
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          }),
        )}
        {/* 큐브 (플레이어) */}
        {players
          .filter((p) => !p.finished)
          .map((p) => (
            <g key={p.userId}>
              <rect
                x={pad + p.c * cell + 4}
                y={pad + p.r * cell + 4}
                width={cell - 8}
                height={cell - 8}
                fill={COLOR_HEX[p.top] ?? "#aaa"}
                stroke="#000"
                strokeWidth={2}
                rx={4}
              />
              <text
                x={pad + p.c * cell + cell / 2}
                y={pad + p.r * cell + cell / 2 + 4}
                textAnchor="middle"
                fontSize={10}
                fill={p.top === "white" || p.top === "yellow" ? "#111" : "#fff"}
                fontWeight="bold"
              >
                {p.nickname.slice(0, 2)}
              </text>
            </g>
          ))}
      </svg>
    </div>
  );
}

function ChoicePrompt({
  state,
  pendingKind,
  isMyChoice,
  remainingSec,
  onChoose,
}: {
  state: StateView;
  pendingKind: ChoiceKind;
  isMyChoice: boolean;
  remainingSec: number;
  onChoose: (value: string | number) => void;
}) {
  const chooser = state.players.find((p) => p.userId === state.pendingChoicePlayerId);
  const chooserName = chooser?.nickname ?? "?";

  const title =
    pendingKind === "color_change"
      ? "윗면 색상 변경"
      : pendingKind === "move_other"
        ? "다른 말 이동"
        : pendingKind === "move_other_yellow"
          ? "노란색 특별 이동 — 아무 말 선택"
          : pendingKind === "exile_destination"
            ? "추방 목적지 선택"
            : "선택";

  const subtitle = isMyChoice
    ? `남은 시간 ${remainingSec}s · 선택하지 않으면 자동 적용`
    : `${chooserName} 선택 중… (${remainingSec}s)`;

  return (
    <div
      className={`rounded-xl border p-3 ${
        isMyChoice
          ? "border-amber-400/40 bg-amber-500/10"
          : "border-white/10 bg-zinc-900/40"
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-amber-200">{title}</h3>
        <span className="text-xs text-zinc-400">{subtitle}</span>
      </div>

      {pendingKind === "color_change" && isMyChoice && (
        <div className="flex flex-wrap gap-2">
          {state.choiceColors.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => onChoose(color)}
              className="flex items-center gap-2 rounded-md border border-white/15 bg-black/30 px-3 py-2 text-xs text-zinc-100 transition hover:bg-black/50"
            >
              <span
                className="inline-block h-4 w-4 rounded border border-black/30"
                style={{ background: COLOR_HEX[color] ?? "#aaa" }}
              />
              {color}
            </button>
          ))}
        </div>
      )}

      {(pendingKind === "move_other" || pendingKind === "move_other_yellow") && isMyChoice && (
        <div className="flex flex-wrap gap-2">
          {state.choiceTargets.map((tid) => {
            const t = state.players.find((p) => p.userId === tid);
            return (
              <button
                key={tid}
                type="button"
                onClick={() => onChoose(tid)}
                className="flex items-center gap-2 rounded-md border border-white/15 bg-black/30 px-3 py-2 text-xs text-zinc-100 transition hover:bg-black/50"
              >
                <span
                  className="inline-block h-4 w-4 rounded border border-black/30"
                  style={{ background: COLOR_HEX[t?.top ?? "white"] ?? "#aaa" }}
                />
                <span className="font-medium">{t?.nickname ?? tid.slice(0, 8)}</span>
                <span className="text-zinc-500">
                  ({t?.r},{t?.c})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {pendingKind === "exile_destination" && isMyChoice && (
        <p className="text-xs text-zinc-300">
          보드에서 깜박이는 셀 중 하나를 클릭해 추방 목적지를 선택하세요.
        </p>
      )}

      {!isMyChoice && (
        <p className="text-xs text-zinc-400">
          {pendingKind === "exile_destination"
            ? "외곽 빈 셀 중 하나로 추방됩니다."
            : pendingKind === "color_change"
              ? "주변 색상 중 하나로 변경합니다."
              : "다른 말 하나를 골 방향으로 1칸 이동시킵니다."}
        </p>
      )}
    </div>
  );
}

function FinalModal(props: {
  result: FinalResult;
  state: StateView | null;
  currentUserId: string;
}) {
  const { result, state } = props;
  const nicknameByUser = new Map<string, string>();
  for (const p of state?.players ?? []) nicknameByUser.set(p.userId, p.nickname);
  const pointsMap = new Map(
    (result.pointsAwarded ?? []).map((p) => [p.userId, p.pointsAwarded] as const),
  );
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl">
        <h2 className="mb-1 text-xl font-semibold text-zinc-50">
          {result.winnerId ? "🏆 골인!" : "시간 만료"}
        </h2>
        <p className="mb-4 text-xs text-zinc-400">
          {result.reason === "goal"
            ? "플레이어가 중앙에 도달했습니다."
            : result.reason === "max_rounds"
              ? "최대 라운드 도달"
              : "강제 종료"}
        </p>
        <ol className="flex flex-col gap-1.5">
          {result.rankings.map((r) => (
            <li
              key={r.userId}
              className="flex items-center gap-2 rounded-md bg-black/30 px-3 py-2 text-xs"
            >
              <span className="font-mono text-zinc-500">#{r.rank}</span>
              <span className="flex-1 text-zinc-200">
                {nicknameByUser.get(r.userId) ?? r.userId.slice(0, 8)}
              </span>
              <span className="text-zinc-500">{r.finished ? "골인" : `✕${r.exileCount}`}</span>
              {r.penaltyApplied && (
                <span className="rounded bg-red-500/20 px-1 text-red-300">페널티</span>
              )}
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
