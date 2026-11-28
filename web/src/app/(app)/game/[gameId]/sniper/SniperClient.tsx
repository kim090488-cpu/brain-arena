"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { PlayCard } from "./Card";
import { BetPanel } from "./BetPanel";
import { SnipeModal } from "./SnipeModal";
import { ShowdownOverlay, type HandResultPayload } from "./ShowdownOverlay";
import { HandRankLabel, PLAYER_ACCENT, rankKr } from "./logic";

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
  chips: number;
  folded: boolean;
  allin: boolean;
  currentBet: number;
  totalBetThisHand: number;
  snipeSubmitted: boolean;
  snipeHits: number;
  snipeMisses: number;
  handsWon: number;
};

type StateView = {
  phase: string;
  totalHands: number;
  currentHand: number;
  startingChips: number;
  minRaise: number;
  pot: number;
  currentMaxBet: number;
  currentPlayerIndex: number;
  turnDeadline: number;
  dealerIndex: number;
  communityCards: number[];
  players: PlayerView[];
};

type LogEntry = { id: number; text: string; tone: "info" | "good" | "bad" | "event" };

type FinalRanking = {
  userId: string;
  nickname: string;
  sessionIndex: number;
  chips: number;
  snipeHits: number;
  snipeMisses: number;
  handsWon: number;
  rank: number;
  points: number;
};

type FinalResult = {
  rankings: FinalRanking[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

export function SniperClient({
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
  const [myCards, setMyCards] = useState<number[]>([]);
  const [myCardsForHand, setMyCardsForHand] = useState<number>(-1);
  const [showdown, setShowdown] = useState<HandResultPayload | null>(null);
  const [finalResult, setFinalResult] = useState<FinalResult | null>(null);
  const [gameStartedAt] = useState<number>(() => Date.now());
  const [endedAtMs, setEndedAtMs] = useState<number | null>(null);
  const roomRef = useRef<Room | null>(null);
  const logIdRef = useRef(0);
  const showdownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    return () => {
      if (showdownTimerRef.current) clearTimeout(showdownTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (alreadyEnded) return;
    let cancelled = false;
    const client = new Client(colyseusUrl);

    (async () => {
      try {
        let room: Room | null = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            room = await client.joinOrCreate("sniper", { gameId, token: accessToken });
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
            totalHands: number;
            currentHand: number;
            startingChips: number;
            minRaise: number;
            pot: number;
            currentMaxBet: number;
            currentPlayerIndex: number;
            turnDeadline: number;
            dealerIndex: number;
            communityCards?: Iterable<number>;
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
              chips: p.chips,
              folded: p.folded,
              allin: p.allin,
              currentBet: p.currentBet,
              totalBetThisHand: p.totalBetThisHand,
              snipeSubmitted: p.snipeSubmitted,
              snipeHits: p.snipeHits,
              snipeMisses: p.snipeMisses,
              handsWon: p.handsWon,
            }),
          );
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const communityCards: number[] = [];
          if (s.communityCards) for (const v of s.communityCards) communityCards.push(v);

          setState({
            phase: s.phase,
            totalHands: s.totalHands,
            currentHand: s.currentHand,
            startingChips: s.startingChips,
            minRaise: s.minRaise,
            pot: s.pot,
            currentMaxBet: s.currentMaxBet,
            currentPlayerIndex: s.currentPlayerIndex,
            turnDeadline: s.turnDeadline,
            dealerIndex: s.dealerIndex,
            communityCards,
            players,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage("private_cards", (msg: { handIndex: number; cards: number[] }) => {
          setMyCards(msg.cards);
          setMyCardsForHand(msg.handIndex);
        });

        room.onMessage("hand_started", (msg: { handIndex: number }) => {
          pushLog(`핸드 ${msg.handIndex + 1} 시작`, "event");
          setShowdown(null);
        });

        room.onMessage("community_revealed", () => {
          pushLog("공용 카드 2장 추가 공개", "info");
        });

        room.onMessage("bet_round_ended", () => {
          // 조용히
        });

        room.onMessage(
          "bet_action",
          (msg: { userId: string; kind: string; amount: number }) => {
            const p = roomRef.current?.state as unknown as { players?: Map<string, { nickname: string }> };
            const name = p?.players?.get(msg.userId)?.nickname ?? msg.userId.slice(0, 6);
            const label =
              msg.kind === "check"
                ? "체크"
                : msg.kind === "call"
                  ? `콜 ${msg.amount}`
                  : msg.kind === "raise"
                    ? `레이즈 +${msg.amount}`
                    : msg.kind === "fold"
                      ? "폴드"
                      : `올인 ${msg.amount}`;
            pushLog(`${name} — ${label}`, msg.kind === "fold" ? "bad" : "info");
          },
        );

        room.onMessage("sniping_started", () => {
          pushLog("저격 단계 시작", "event");
        });

        room.onMessage("snipe_progress", () => {
          // 조용히
        });

        room.onMessage("showdown", (msg: HandResultPayload) => {
          setShowdown(msg);
          if (showdownTimerRef.current) clearTimeout(showdownTimerRef.current);
          showdownTimerRef.current = setTimeout(() => setShowdown(null), 2800);
          pushLog("쇼다운", "event");
        });

        room.onMessage("action_rejected", (msg: { reason: string }) => {
          pushLog(`거부: ${msg.reason}`, "bad");
        });

        room.onMessage("snipe_accepted", () => {
          pushLog("저격 제출 완료", "good");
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
        console.error("[sniper] connect failed:", e);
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
  const isMyBetTurn =
    !!state && (state.phase === "bet1" || state.phase === "bet2") && state.currentPlayerIndex === myIndex;
  const isSnipingPhase = state?.phase === "sniping";

  const effectiveMaxBet = useMemo(() => {
    if (!state) return 0;
    let min = Number.POSITIVE_INFINITY;
    for (const p of state.players) {
      if (p.folded) continue;
      const avail = p.chips + p.currentBet;
      if (avail < min) min = avail;
    }
    return min === Number.POSITIVE_INFINITY ? 0 : min;
  }, [state]);

  const timeLeftMs = state ? Math.max(0, state.turnDeadline - now) : 0;

  const sendBet = (action:
    | { kind: "check" | "call" | "fold" | "allin" }
    | { kind: "raise"; amount: number }) => {
    roomRef.current?.send("bet", action);
  };

  const submitSnipe = (target: string, predicted: HandRankLabel) => {
    roomRef.current?.send("snipe", { target, predicted });
  };
  const skipSnipe = () => {
    roomRef.current?.send("snipe", { skip: true });
  };

  // 내 카드는 이번 핸드에 받은 것만 유효
  const myVisibleCards =
    state && myCardsForHand === state.currentHand ? myCards : [];

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">스나이퍼 홀덤</h1>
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
              {" · "}핸드 <span className="font-mono text-zinc-200">{Math.min(state.currentHand + 1, state.totalHands)}</span>/{state.totalHands}
            </p>
          )}
        </div>
        <ConnectionBadge status={status} />
      </header>

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          스나이퍼 홀덤 서버에 접속 중…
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
        <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
          <section className="space-y-4">
            {/* 상대 플레이어 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {state.players
                .filter((p) => p.userId !== currentUserId)
                .map((p) => (
                  <OpponentCard
                    key={p.userId}
                    player={p}
                    isCurrent={p.sessionIndex === state.currentPlayerIndex}
                    isDealer={p.sessionIndex === state.dealerIndex}
                  />
                ))}
            </div>

            {/* 포커 테이블 중앙 */}
            <div className="rounded-3xl border border-emerald-900/50 bg-gradient-to-b from-emerald-950/60 to-emerald-950/30 p-5 shadow-inner">
              <div className="flex flex-col items-center gap-3">
                <div className="text-center">
                  <div className="text-[10px] uppercase tracking-widest text-emerald-400/70">공용 카드</div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {[0, 1, 2, 3].map((i) =>
                    state.communityCards[i] !== undefined ? (
                      <PlayCard key={i} value={state.communityCards[i]} size="lg" />
                    ) : (
                      <PlayCard key={i} size="lg" />
                    ),
                  )}
                </div>
                <div className="mt-2 flex items-center gap-4 text-sm">
                  <div className="rounded-full bg-black/40 px-4 py-1.5">
                    <span className="text-[10px] uppercase tracking-widest text-emerald-300/80">pot</span>{" "}
                    <span className="ml-1 font-mono font-bold text-emerald-200">{state.pot}</span>
                  </div>
                  {state.currentMaxBet > 0 && (
                    <div className="rounded-full bg-black/40 px-4 py-1.5">
                      <span className="text-[10px] uppercase tracking-widest text-zinc-400">max bet</span>{" "}
                      <span className="ml-1 font-mono text-zinc-200">{state.currentMaxBet}</span>
                    </div>
                  )}
                </div>
                {(state.phase === "bet1" || state.phase === "bet2") && (
                  <div className="w-full max-w-xs text-center text-xs text-emerald-200/70">
                    {isMyBetTurn ? "당신의 차례" : "상대 차례"} · 남은{" "}
                    <span className="font-mono">{(timeLeftMs / 1000).toFixed(1)}s</span>
                  </div>
                )}
              </div>
            </div>

            {/* 내 영역 */}
            <div className="rounded-2xl border border-white/10 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex gap-1.5">
                    {myVisibleCards.length === 2 ? (
                      myVisibleCards.map((v, i) => <PlayCard key={i} value={v} size="md" />)
                    ) : (
                      <>
                        <PlayCard size="md" />
                        <PlayCard size="md" />
                      </>
                    )}
                  </div>
                  <div>
                    <div className="text-sm font-medium text-zinc-100">
                      {me?.nickname ?? "나"}
                      {me?.folded && (
                        <span className="ml-2 rounded bg-zinc-700/70 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          폴드
                        </span>
                      )}
                      {me?.allin && (
                        <span className="ml-2 rounded bg-rose-500/30 px-1.5 py-0.5 text-[10px] text-rose-200">
                          올인
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-400">
                      칩 <span className="font-mono text-zinc-200">{me?.chips ?? 0}</span>
                      {me && me.currentBet > 0 && (
                        <>
                          {" · "}이번 라운드 투자{" "}
                          <span className="font-mono text-zinc-200">{me.currentBet}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-3">
                <BetPanel
                  disabled={!isMyBetTurn || !!me?.folded || !!me?.allin}
                  disabledReason={
                    me?.folded
                      ? "이번 핸드는 폴드 상태입니다."
                      : me?.allin
                        ? "올인 상태입니다. 남은 라운드는 자동 진행됩니다."
                        : !isMyBetTurn
                          ? state.phase === "bet1" || state.phase === "bet2"
                            ? "상대의 차례입니다."
                            : "지금은 베팅 단계가 아닙니다."
                          : undefined
                  }
                  myChips={me?.chips ?? 0}
                  myCurrentBet={me?.currentBet ?? 0}
                  currentMaxBet={state.currentMaxBet}
                  minRaise={state.minRaise}
                  effectiveMaxBet={effectiveMaxBet}
                  onAction={sendBet}
                />
              </div>
            </div>
          </section>

          <aside className="space-y-3">
            <PlayerList players={state.players} currentUserId={currentUserId} />
            <LogPanel logs={logs} />
            <LegendPanel />
          </aside>
        </div>
      )}

      {isSnipingPhase && state && me && (
        <SnipeModal
          players={state.players.map((p) => ({
            userId: p.userId,
            nickname: p.nickname,
            sessionIndex: p.sessionIndex,
            folded: p.folded,
            isMe: p.userId === currentUserId,
          }))}
          deadline={state.turnDeadline}
          now={now}
          submitted={!!me.snipeSubmitted}
          onSubmit={submitSnipe}
          onSkip={skipSnipe}
        />
      )}

      {showdown && state && (
        <ShowdownOverlay
          result={showdown}
          players={state.players.map((p) => ({
            userId: p.userId,
            nickname: p.nickname,
            sessionIndex: p.sessionIndex,
          }))}
          totalHands={state.totalHands}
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

function OpponentCard({
  player,
  isCurrent,
  isDealer,
}: {
  player: PlayerView;
  isCurrent: boolean;
  isDealer: boolean;
}) {
  const accent = PLAYER_ACCENT[player.sessionIndex] ?? PLAYER_ACCENT[0];
  return (
    <div
      className={`rounded-xl border p-2.5 transition ${
        isCurrent ? `${accent.bg} border-transparent ring-2 ${accent.ring}` : "border-white/10 bg-zinc-900/40"
      }`}
    >
      <div className="flex items-center justify-between gap-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className={`h-2 w-2 rounded-full ${accent.bg} ring-1 ${accent.ring}`} />
            <span className={`truncate text-xs font-medium ${isCurrent ? accent.text : "text-zinc-100"}`}>
              {player.nickname}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-zinc-400">
            <span>칩 <span className="font-mono text-zinc-200">{player.chips}</span></span>
            {isDealer && <span className="rounded bg-amber-500/30 px-1 text-[9px] text-amber-200">선</span>}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between">
        <div className="flex gap-0.5">
          <PlayCard size="sm" dim={player.folded} />
          <PlayCard size="sm" dim={player.folded} />
        </div>
        <div className="flex flex-col items-end gap-0.5">
          {player.folded && (
            <span className="rounded bg-zinc-700/70 px-1 text-[9px] text-zinc-300">폴드</span>
          )}
          {player.allin && (
            <span className="rounded bg-rose-500/30 px-1 text-[9px] text-rose-200">올인</span>
          )}
          {player.currentBet > 0 && (
            <span className="rounded bg-black/40 px-1 font-mono text-[10px] text-zinc-200">
              {player.currentBet}
            </span>
          )}
          {player.snipeSubmitted && (
            <span className="rounded bg-amber-500/30 px-1 text-[9px] text-amber-200">저격제출</span>
          )}
        </div>
      </div>
    </div>
  );
}

function PlayerList({
  players,
  currentUserId,
}: {
  players: PlayerView[];
  currentUserId: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">플레이어</h2>
      <ol className="space-y-1">
        {players.map((p) => {
          const accent = PLAYER_ACCENT[p.sessionIndex] ?? PLAYER_ACCENT[0];
          const isMe = p.userId === currentUserId;
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded px-2 py-1 text-xs ${
                isMe ? "bg-cyan-500/10 text-cyan-100" : "text-zinc-300"
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${accent.bg} ring-1 ${accent.ring}`} />
                <span className="truncate font-medium">{p.nickname}</span>
                {!p.connected && (
                  <span className="rounded bg-red-500/20 px-1 text-[9px] text-red-300">끊김</span>
                )}
              </div>
              <span className="font-mono text-zinc-100">{p.chips}</span>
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
        <li>개인 2장 + 공용 4장으로 최적 족보</li>
        <li>베팅 2라운드 → 저격 → 쇼다운</li>
        <li>저격 적중 시 상대 그 핸드 패배</li>
        <li>총 10핸드, 칩 많은 쪽 승리</li>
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
                    <div className="font-medium text-zinc-100">
                      {r.nickname}
                      {isMe && (
                        <span className="ml-2 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                          나
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      저격 {r.snipeHits}적중 / {r.snipeMisses}빗나감 · 핸드 승 {r.handsWon}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-lg font-semibold text-zinc-100">{r.chips}</div>
                  <div className="text-[10px] text-zinc-500">최종 칩</div>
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

// Suppress unused warning for rankKr (referenced indirectly via ShowdownOverlay).
void rankKr;
