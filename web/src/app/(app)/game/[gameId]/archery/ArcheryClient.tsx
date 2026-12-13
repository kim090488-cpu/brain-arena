"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { joinOrReconnect, clearReconnectionToken } from "@/lib/colyseus-reconnect";
import { ForfeitButton } from "../ForfeitButton";
import { GameHeader, GAME_THEME } from "../GameHeader";
import { CardDeck } from "./CardDeck";
import { FormulaInput } from "./FormulaInput";
import { TargetBoard, type CellView } from "./TargetBoard";
import { requestRematch } from "../../../rooms/actions";
import { playArrow, playBonus, playLose, playReveal, playWin, playWrong } from "./sound";

// 2026-11-27: 2v2 모드 제거, archery는 1v1 전용. A/B 표기는 닉네임으로 대체.

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";
type Side = "a" | "b";

type PlayerView = {
  userId: string;
  nickname: string;
  side: Side;
  teamIndex: number;
  connected: boolean;
  needCardCount: number;
  selectedCount: number;
  remainingCards: number[];
  wrongLockUntil: number;
  passed: boolean;
  rematchRequested: boolean;
};

type StateView = {
  phase: "waiting" | "card_select" | "reveal" | "battle" | "round_end" | "ended" | string;
  mode: "1v1";
  totalRounds: number;
  currentRound: number;
  targetScore: number;
  cardSelectSeconds: number;
  roundSeconds: number;
  wrongLockSeconds: number;
  useAllFour: boolean;
  phaseStartedAt: number;
  phaseDeadline: number;
  scoreA: number;
  scoreB: number;
  cells: CellView[];
  revealedCards: number[];
  players: PlayerView[];
  winnerSide: "a" | "b" | "draw" | "";
  endReason: "target_score" | "rounds_done" | "forfeit" | "";
};

type LogEntry = { id: number; text: string; tone: "info" | "good" | "bad" | "event" };

/** Colyseus Room의 현재 state에서 내 side를 뽑는다. handler 내부에서 stale state 피하기용. */
function currentMySide(room: Room, uid: string): Side | null {
  const s = room.state as unknown as { players?: Map<string, PlayerView> };
  let out: Side | null = null;
  s.players?.forEach((p) => {
    if (p.userId === uid) out = p.side as Side;
  });
  return out;
}

export function ArcheryClient({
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
  const [selectedCardIdxs, setSelectedCardIdxs] = useState<Set<number>>(new Set());
  const [selectedCell, setSelectedCell] = useState<{ ring: number; index: number } | null>(null);
  const [formula, setFormula] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [finalPopup, setFinalPopup] = useState<{
    reason: string;
    winnerSide: "a" | "b" | "draw";
    claims: Array<{ round: number; side: Side; ring: number; index: number; value: number; formula: string; userId: string }>;
    pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  } | null>(null);
  const [rematchPending, setRematchPending] = useState(false);
  const [rematchError, setRematchError] = useState<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  const logIdRef = useRef(0);

  const pushLog = (text: string, tone: LogEntry["tone"] = "info") => {
    const id = ++logIdRef.current;
    setLogs((prev) => [{ id, text, tone }, ...prev].slice(0, 30));
  };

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
        const room: Room = await joinOrReconnect(client, gameId, "archery", {
          gameId,
          token: accessToken,
        });
        if (cancelled) {
          room.leave();
          return;
        }
        roomRef.current = room;
        setStatus("connected");

        const syncView = () => {
          const s = room.state as unknown as {
            phase: string;
            mode: string;
            totalRounds: number;
            currentRound: number;
            targetScore: number;
            cardSelectSeconds: number;
            roundSeconds: number;
            wrongLockSeconds: number;
            useAllFour: boolean;
            phaseStartedAt: number;
            phaseDeadline: number;
            scoreA: number;
            scoreB: number;
            winnerSide: string;
            endReason: string;
            cells?: Iterable<CellView>;
            revealedCards?: Iterable<number>;
            players?: Map<string, PlayerView>;
          };
          if (!s) return;
          const players: PlayerView[] = [];
          s.players?.forEach((p) =>
            players.push({
              userId: p.userId,
              nickname: p.nickname,
              side: p.side as Side,
              teamIndex: p.teamIndex,
              connected: p.connected,
              needCardCount: p.needCardCount,
              selectedCount: p.selectedCount,
              remainingCards: [...p.remainingCards],
              wrongLockUntil: p.wrongLockUntil,
              passed: p.passed,
              rematchRequested: p.rematchRequested,
            }),
          );
          players.sort((a, b) => {
            if (a.side !== b.side) return a.side === "a" ? -1 : 1;
            return a.teamIndex - b.teamIndex;
          });
          const cells: CellView[] = [];
          if (s.cells)
            for (const c of s.cells)
              cells.push({
                ring: c.ring,
                index: c.index,
                value: c.value,
                owner: c.owner as "" | "a" | "b",
                formula: c.formula,
                bonus: c.bonus,
              });
          const revealed: number[] = [];
          if (s.revealedCards) for (const v of s.revealedCards) revealed.push(v);
          setState({
            phase: s.phase,
            mode: "1v1",
            totalRounds: s.totalRounds,
            currentRound: s.currentRound,
            targetScore: s.targetScore,
            cardSelectSeconds: s.cardSelectSeconds,
            roundSeconds: s.roundSeconds,
            wrongLockSeconds: s.wrongLockSeconds,
            useAllFour: s.useAllFour,
            phaseStartedAt: s.phaseStartedAt,
            phaseDeadline: s.phaseDeadline,
            scoreA: s.scoreA,
            scoreB: s.scoreB,
            cells,
            revealedCards: revealed,
            players,
            winnerSide: s.winnerSide as StateView["winnerSide"],
            endReason: s.endReason as StateView["endReason"],
          });
        };
        room.onStateChange(syncView);
        syncView();

        room.onMessage("round_started", (msg: { round: number }) => {
          setSelectedCardIdxs(new Set());
          setSelectedCell(null);
          setFormula("");
          pushLog(`라운드 ${msg.round} 시작`, "event");
        });
        room.onMessage("cards_revealed", (msg: { cards: number[] }) => {
          playReveal();
          pushLog(`카드 공개: ${msg.cards.join(", ")}`, "event");
        });
        room.onMessage(
          "claim",
          (msg: { ring: number; index: number; value: number; side: Side; userId: string; formula: string; bonuses?: Array<{ ring: number; owner: Side }> }) => {
            const mySideLive = currentMySide(room, currentUserId);
            // room.state에서 claimer 닉네임과 모드 조회(stale state 피함)
            const roomState = room.state as unknown as {
              mode?: string;
              players?: Map<string, PlayerView>;
            };
            let name = msg.userId.slice(0, 6);
            roomState.players?.forEach((p) => {
              if (p.userId === msg.userId) name = p.nickname;
            });
            playArrow();
            const ringName = ["흰", "검", "파", "빨", "노"][msg.ring];
            pushLog(`${name} → ${ringName} ${msg.value} = ${msg.formula}`, "good");
            if (msg.bonuses && msg.bonuses.length > 0) {
              const myBonus = msg.bonuses.some((b) => b.owner === mySideLive);
              if (myBonus) playBonus();
              pushLog(`보너스 ${msg.bonuses.length}개 발동 (+2점씩)`, "event");
            }
          },
        );
        room.onMessage("submit_wrong", (msg: { reason: string }) => {
          playWrong();
          pushLog(`오답: ${msg.reason}`, "bad");
        });
        room.onMessage("submit_rejected", (msg: { reason: string }) => {
          pushLog(`거부: ${msg.reason}`, "bad");
        });
        room.onMessage("round_ended", (msg: { round: number; scoreA: number; scoreB: number }) => {
          pushLog(`라운드 ${msg.round} 종료 (${msg.scoreA} : ${msg.scoreB})`, "event");
        });
        room.onMessage(
          "game_ended",
          (msg: {
            reason: "target_score" | "rounds_done" | "forfeit";
            winnerSide: "a" | "b" | "draw";
            claims: Array<{ round: number; side: Side; ring: number; index: number; value: number; formula: string; userId: string }>;
            pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
          }) => {
            clearReconnectionToken(gameId);
            setFinalPopup({
              reason: msg.reason,
              winnerSide: msg.winnerSide,
              claims: msg.claims,
              pointsAwarded: msg.pointsAwarded,
            });
            const iWon = msg.winnerSide === currentMySide(room, currentUserId);
            if (msg.winnerSide === "draw") pushLog("무승부", "event");
            else if (iWon) {
              playWin();
              pushLog("승리", "good");
            } else {
              playLose();
              pushLog("패배", "bad");
            }
          },
        );
        room.onMessage("rematch_update", () => {
          /* state로 반영됨 */
        });
        room.onMessage("pick_rejected", (msg: { reason: string }) => {
          pushLog(`카드 거부: ${msg.reason}`, "bad");
        });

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
        console.error("[archery] connect failed:", e);
        setStatus("error");
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      const room = roomRef.current;
      roomRef.current = null;
      if (room) room.leave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, accessToken, colyseusUrl, alreadyEnded]);

  const me = state?.players.find((p) => p.userId === currentUserId);
  const mySide: Side | null = me?.side ?? null;
  const opponent = state?.players.find((p) => p.userId !== currentUserId);

  const canPickCards =
    state?.phase === "card_select" && me && me.selectedCount < me.needCardCount;

  const myLockRemain = useMemo(() => {
    if (!me) return 0;
    return Math.max(0, me.wrongLockUntil - now);
  }, [me, now]);

  const timeLeftMs = state && (state.phase === "card_select" || state.phase === "battle")
    ? Math.max(0, state.phaseDeadline - now)
    : 0;
  const totalPhaseMs =
    state?.phase === "card_select"
      ? (state?.cardSelectSeconds ?? 20) * 1000
      : (state?.roundSeconds ?? 180) * 1000;
  const timePct =
    state && (state.phase === "card_select" || state.phase === "battle")
      ? Math.min(100, (timeLeftMs / totalPhaseMs) * 100)
      : 0;

  const toggleCardIdx = (idx: number) => {
    if (!canPickCards || !me) return;
    setSelectedCardIdxs((cur) => {
      const next = new Set(cur);
      if (next.has(idx)) next.delete(idx);
      else if (next.size < me.needCardCount) next.add(idx);
      return next;
    });
  };
  const confirmPick = () => {
    if (!canPickCards || !me) return;
    if (selectedCardIdxs.size !== me.needCardCount) return;
    const cards = [...selectedCardIdxs].map((i) => me.remainingCards[i]);
    roomRef.current?.send("pick_cards", { cards });
  };
  const randomPick = () => {
    if (!canPickCards || !me) return;
    const idxs: number[] = [];
    while (idxs.length < me.needCardCount) {
      const i = Math.floor(Math.random() * me.remainingCards.length);
      if (!idxs.includes(i)) idxs.push(i);
    }
    const cards = idxs.map((i) => me.remainingCards[i]);
    roomRef.current?.send("pick_cards", { cards });
  };

  const onSelectCell = (ring: number, index: number) => {
    if (!state || state.phase !== "battle") return;
    const cell = state.cells.find((c) => c.ring === ring && c.index === index);
    if (!cell || cell.owner) return;
    setSelectedCell({ ring, index });
  };
  const onSubmitFormula = () => {
    if (!selectedCell) return;
    if (!formula.trim()) return;
    roomRef.current?.send("submit", { ring: selectedCell.ring, index: selectedCell.index, formula });
    setFormula("");
  };
  const onPass = () => {
    roomRef.current?.send("pass", {});
  };
  const onRematchLocal = () => {
    roomRef.current?.send("rematch", {});
  };

  const bothRematch = useMemo(() => {
    if (!state) return false;
    return (
      state.players.length === state.players.length &&
      state.players.every((p) => p.rematchRequested)
    );
  }, [state]);

  // 양쪽 모두 서버액션 호출. side='a' 는 즉시, 'b' 는 400ms 지연 → race 최소화.
  // 늦게 호출한 쪽은 서버액션 서두의 existing 분기 또는 23505 fallback 으로 기존 세션 redirect.
  useEffect(() => {
    if (!bothRematch || rematchPending) return;
    let cancelled = false;
    const delay = mySide === "a" ? 0 : 400;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void (async () => {
        if (cancelled) return;
        setRematchPending(true);
        try {
          const r = await requestRematch(roomId);
          if (cancelled) return;
          if (!r.ok) {
            setRematchError(r.error);
            setRematchPending(false);
          }
        } catch (e) {
          if (cancelled) return;
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("NEXT_REDIRECT")) return;
          setRematchError(msg);
          setRematchPending(false);
        }
      })();
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bothRematch, mySide, roomId, rematchPending]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-3 py-4 sm:px-6 sm:py-6">
      <GameHeader
        gameType="archery_v1"
        gameIdShort={gameId.slice(0, 6)}
        statusLine={
          state && (
            <>
              <span className="font-mono text-zinc-300">{state.mode}</span>
              {" · phase "}
              <span className="font-mono text-zinc-200">{state.phase}</span>
              {state.currentRound > 0 && (
                <>
                  {" · round "}
                  <span className="font-mono text-zinc-200">
                    {state.currentRound}/{state.totalRounds}
                  </span>
                </>
              )}
            </>
          )
        }
        right={
          <>
            {status === "connected" && state?.phase !== "ended" && (
              <ForfeitButton onConfirm={() => roomRef.current?.send("forfeit")} />
            )}
            <ConnBadge status={status} />
          </>
        }
      />

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          수식 양궁 서버에 접속 중…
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
            로비로
          </Link>
        </div>
      )}

      {status === "connected" && state && (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <section className="space-y-3">
            <ScoreBar state={state} timeLeftMs={timeLeftMs} timePct={timePct} />

            <TargetBoard
              cells={state.cells}
              mySide={mySide ?? "a"}
              selected={selectedCell}
              teammateAiming={null}
              disabled={state.phase !== "battle" || !!me?.passed || myLockRemain > 0}
              onSelect={onSelectCell}
            />

            {state.phase === "battle" && (
              <>
                {!selectedCell && !me?.passed && myLockRemain === 0 && (
                  <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-center text-sm font-semibold text-amber-200">
                    먼저 위 과녁에서 차지할 타깃 칸을 클릭하세요
                  </div>
                )}
                {selectedCell && (
                  <div className="rounded-xl border border-emerald-400/40 bg-emerald-500/10 p-2 text-center text-xs text-emerald-200">
                    타깃 선택:{" "}
                    <span className="font-mono text-emerald-100">
                      {["흰", "검", "파", "빨", "노"][selectedCell.ring]}{" "}
                      {
                        state.cells.find(
                          (c) =>
                            c.ring === selectedCell.ring &&
                            c.index === selectedCell.index,
                        )?.value
                      }
                    </span>{" "}
                    — 이 숫자가 결과로 나오는 수식을 입력
                  </div>
                )}
                <FormulaInput
                  value={formula}
                  onChange={setFormula}
                  allowedNumbers={state.revealedCards}
                  useAllFour={state.useAllFour}
                  disabled={!selectedCell || me?.passed || myLockRemain > 0}
                  wrongLockMs={myLockRemain}
                  onSubmit={onSubmitFormula}
                />
              </>
            )}

            {state.phase === "card_select" && me && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
                {me.selectedCount >= me.needCardCount ? (
                  <div className="text-center text-xs text-emerald-300">
                    ✓ 선택 완료 — 상대 선택 대기 중
                  </div>
                ) : (
                  <>
                    <div className="mb-2 text-sm text-zinc-200">
                      아래 손패에서{" "}
                      <span className="font-bold text-emerald-300">
                        {me.needCardCount}장
                      </span>
                      을 선택한 뒤 확정하세요{" "}
                      <span
                        className={`ml-1 font-mono ${
                          selectedCardIdxs.size === me.needCardCount
                            ? "text-emerald-300"
                            : "text-amber-300"
                        }`}
                      >
                        ({selectedCardIdxs.size}/{me.needCardCount})
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={confirmPick}
                        disabled={selectedCardIdxs.size !== me.needCardCount}
                        className={`flex-1 rounded-md py-2 text-sm font-bold transition ${
                          selectedCardIdxs.size === me.needCardCount
                            ? "bg-emerald-500 text-black hover:bg-emerald-400 active:scale-95"
                            : "bg-white/5 text-zinc-600"
                        }`}
                      >
                        {selectedCardIdxs.size === me.needCardCount
                          ? "카드 확정"
                          : `${me.needCardCount - selectedCardIdxs.size}장 더 선택`}
                      </button>
                      <button
                        type="button"
                        onClick={randomPick}
                        className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300 transition hover:bg-white/5"
                      >
                        랜덤 자동
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {me && (
              <CardDeck
                title="내 손패"
                cards={me.remainingCards}
                selectedIndices={state.phase === "card_select" ? selectedCardIdxs : undefined}
                disabled={state.phase !== "card_select"}
                onToggle={state.phase === "card_select" ? toggleCardIdx : undefined}
                highlight="me"
              />
            )}

            {state.phase === "battle" && (
              <div className="flex items-center justify-between rounded-xl border border-white/10 bg-zinc-900/40 p-3 text-xs text-zinc-300">
                <span>
                  {me?.passed
                    ? "패스 처리됨. 상대 패스 대기"
                    : "타깃을 고르고 수식을 제출하세요"}
                </span>
                <button
                  type="button"
                  onClick={onPass}
                  disabled={me?.passed}
                  className="rounded-md border border-white/10 px-3 py-1 text-xs text-zinc-300 transition hover:bg-white/5 disabled:opacity-40"
                >
                  패스
                </button>
              </div>
            )}
          </section>

          <aside className="space-y-3">
            <PlayersPanel players={state.players} currentUserId={currentUserId} />
            {opponent && (
              <CardDeck
                title={`상대 — ${opponent.nickname}`}
                cards={opponent.remainingCards}
                highlight="opp"
              />
            )}
            <LogPanel logs={logs} />
          </aside>
        </div>
      )}

      {finalPopup && (
        <FinalModal
          mySide={mySide}
          popup={finalPopup}
          players={state?.players ?? []}
          currentUserId={currentUserId}
          onRematch={onRematchLocal}
          rematchPending={rematchPending}
          rematchError={rematchError}
          bothRematch={bothRematch}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------
// 서브 컴포넌트
// ------------------------------------------------------------

function ConnBadge({ status }: { status: ConnStatus }) {
  const map: Record<ConnStatus, { label: string; cls: string }> = {
    connecting: { label: "접속 중", cls: "bg-amber-500/20 text-amber-300" },
    connected: { label: "접속됨", cls: "bg-green-500/20 text-green-300" },
    error: { label: "오류", cls: "bg-red-500/20 text-red-300" },
    ended: { label: "종료", cls: "bg-white/10 text-zinc-300" },
  };
  const { label, cls } = map[status];
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${cls}`}>{label}</span>;
}

function ScoreBar({ state, timeLeftMs, timePct }: { state: StateView; timeLeftMs: number; timePct: number }) {
  const pctA = Math.min(100, (state.scoreA / state.targetScore) * 100);
  const pctB = Math.min(100, (state.scoreB / state.targetScore) * 100);
  const sideLabel = (side: "a" | "b"): string => {
    const p = state.players.find((x) => x.side === side);
    return p?.nickname ?? "—";
  };
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-semibold text-emerald-300">
          {sideLabel("a")} {state.scoreA}
        </span>
        <span className="shrink-0 text-zinc-400">목표 {state.targetScore}</span>
        <span className="min-w-0 flex-1 truncate text-right font-semibold text-orange-300">
          {sideLabel("b")} {state.scoreB}
        </span>
      </div>
      <div className="mb-2 flex h-2 overflow-hidden rounded-full bg-black/40">
        <div className="bg-emerald-500" style={{ width: `${pctA / 2}%` }} />
        <div className="flex-1" />
        <div className="bg-orange-500 justify-self-end" style={{ width: `${pctB / 2}%`, marginLeft: "auto" }} />
      </div>
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span>
          {state.phase === "card_select"
            ? "카드 선택"
            : state.phase === "reveal"
              ? "카드 공개"
              : state.phase === "battle"
                ? "제출"
                : state.phase === "round_end"
                  ? "라운드 전환"
                  : "—"}
        </span>
        <span className="font-mono">
          {state.phase === "card_select" || state.phase === "battle"
            ? `${(timeLeftMs / 1000).toFixed(1)}s`
            : "—"}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/5">
        <div
          className={`h-full transition-all duration-200 ${
            timePct > 40 ? "bg-cyan-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
          }`}
          style={{ width: `${timePct}%` }}
        />
      </div>
      {state.revealedCards.length > 0 && (
        <div className="mt-2 text-xs text-zinc-400">
          공개 숫자:{" "}
          {state.revealedCards.map((n, i) => (
            <span key={i} className="mx-0.5 inline-block rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-emerald-200">
              {n}
            </span>
          ))}
          {state.useAllFour && (
            <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
              4개 모두 사용 필수
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function PlayersPanel({
  players,
  currentUserId,
}: {
  players: PlayerView[];
  currentUserId: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">플레이어</h2>
      <ul className="space-y-1">
        {players.map((p) => {
          const isMe = p.userId === currentUserId;
          return (
            <li key={p.userId} className="flex items-center justify-between text-sm">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    p.side === "a" ? "bg-emerald-400" : "bg-orange-400"
                  }`}
                />
                <span className={`truncate ${isMe ? "font-semibold text-emerald-100" : "text-zinc-200"}`}>
                  {p.nickname}
                </span>
                {isMe && <span className="rounded bg-emerald-500/20 px-1 text-[10px] text-emerald-300">나</span>}
                {!p.connected && <span className="rounded bg-red-500/20 px-1 text-[10px] text-red-300">끊김</span>}
                {p.passed && <span className="rounded bg-zinc-500/30 px-1 text-[10px] text-zinc-300">패스</span>}
              </div>
              <span className="font-mono text-xs text-zinc-400">
                {p.remainingCards.length}장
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
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">로그</h2>
      {logs.length === 0 ? (
        <p className="text-xs text-zinc-500">—</p>
      ) : (
        <ul className="max-h-60 space-y-0.5 overflow-y-auto text-xs">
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

function FinalModal({
  mySide,
  popup,
  players,
  currentUserId,
  onRematch,
  rematchPending,
  rematchError,
  bothRematch,
}: {
  mySide: Side | null;
  popup: {
    reason: string;
    winnerSide: "a" | "b" | "draw";
    claims: Array<{ round: number; side: Side; ring: number; index: number; value: number; formula: string; userId: string }>;
    pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
  };
  players: PlayerView[];
  currentUserId: string;
  onRematch: () => void;
  rematchPending: boolean;
  rematchError: string | null;
  bothRematch: boolean;
}) {
  const me = players.find((p) => p.userId === currentUserId);
  const myWin = mySide && popup.winnerSide === mySide;
  const isDraw = popup.winnerSide === "draw";
  const title = isDraw
    ? "무승부"
    : popup.reason === "forfeit"
      ? myWin
        ? "기권승"
        : "기권패"
      : myWin
        ? "승리"
        : "패배";
  const titleCls = isDraw ? "text-zinc-200" : myWin ? "text-emerald-300" : "text-rose-300";
  const earned = popup.pointsAwarded?.find((p) => p.userId === currentUserId)?.pointsAwarded ?? 0;
  const ringName = ["흰", "검", "파", "빨", "노"];

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-zinc-900 p-6">
        <h2 className={`mb-1 text-3xl font-black ${titleCls}`}>{title}</h2>
        <p className="mb-4 text-xs text-zinc-400">
          {popup.reason === "target_score" ? "목표 점수 도달" : popup.reason === "rounds_done" ? "6라운드 종료" : "상대 연결 끊김"}
          {" · "}획득 포인트{" "}
          <span
            className={`font-mono ${
              earned > 0 ? "text-emerald-300" : earned < 0 ? "text-rose-400" : "text-zinc-400"
            }`}
          >
            {earned > 0 ? "+" : ""}
            {earned}P
          </span>
        </p>

        <div className="mb-4 max-h-60 overflow-y-auto rounded-md border border-white/5 bg-black/20">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-zinc-900/90 text-zinc-500">
              <tr>
                <th className="px-2 py-1">R</th>
                <th className="px-2 py-1">플레이어</th>
                <th className="px-2 py-1">타깃</th>
                <th className="px-2 py-1">수식</th>
              </tr>
            </thead>
            <tbody>
              {popup.claims.map((c, i) => {
                const claimer = players.find((p) => p.userId === c.userId);
                const nickname = claimer?.nickname ?? c.userId.slice(0, 6);
                const sideColor = c.side === "a" ? "text-emerald-300" : "text-orange-300";
                return (
                  <tr key={i} className="border-t border-white/5">
                    <td className="px-2 py-1 font-mono text-zinc-300">{c.round}</td>
                    <td className="px-2 py-1">
                      <span className={sideColor}>{nickname}</span>
                    </td>
                    <td className="px-2 py-1 font-mono text-zinc-100">
                      {ringName[c.ring]} {c.value}
                    </td>
                    <td className="px-2 py-1 font-mono text-emerald-200">{c.formula}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {rematchError && (
          <p className="mb-2 rounded bg-rose-500/10 px-2 py-1 text-xs text-rose-300">
            재대결 실패: {rematchError}
          </p>
        )}
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="text-zinc-400">
            재대결 요청:{" "}
            {players
              .map((p) => `${p.nickname}${p.rematchRequested ? " ✓" : ""}`)
              .join(" / ")}
          </span>
          {bothRematch && (
            <span className="text-emerald-300">
              {rematchPending ? "새 방 생성 중…" : "전원 수락"}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <Link
            href="/lobby"
            className="flex-1 rounded-md border border-white/10 py-2 text-center text-sm text-zinc-200 transition hover:bg-white/5"
          >
            로비로
          </Link>
          <button
            type="button"
            onClick={onRematch}
            disabled={me?.rematchRequested || rematchPending}
            className={`flex-1 rounded-md py-2 text-center text-sm font-semibold transition ${
              me?.rematchRequested || rematchPending
                ? "bg-white/5 text-zinc-600"
                : "bg-emerald-500 text-black hover:bg-emerald-400"
            }`}
          >
            {me?.rematchRequested ? "대기 중…" : "재대결"}
          </button>
        </div>
      </div>
    </div>
  );
}
