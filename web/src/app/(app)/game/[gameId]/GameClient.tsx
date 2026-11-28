"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { type RuleTemplate } from "./HintPanel";
import { StockCard, type RoundTradeStats } from "./StockCard";
import { ResultModal, type RankingEntry } from "./ResultModal";

/**
 * Phase 3-b 뼈대.
 *   - Colyseus 접속 + 상태 수신
 *   - round_started / round_ended / game_ended 메시지 로깅
 *   - 실제 거래 UI, 가격 테이블, 결과 공개 등은 Phase 6
 */

type Props = {
  gameId: string;
  roomId: string;
  accessToken: string;
  colyseusUrl: string;
  currentUserId: string;
  alreadyEnded: boolean;
};

type SymbolView = {
  symbol: string;
  price: number;
  prevPrice: number;
  rose: boolean;
  fell: boolean;
  lastDeltaPct: number;
};

type PlayerView = {
  userId: string;
  nickname: string;
  cash: number;
  totalAsset: number;
  rank: number;
  connected: boolean;
  sessionIndex: number;
  holdings: Record<string, number>;
};

type StateView = {
  phase: "waiting" | "trading" | "resolving" | "ended" | string;
  round: number;
  maxRound: number;
  roundStartedAt: number;
  roundDeadline: number;
  symbols: SymbolView[];
  players: PlayerView[];
  revealedHintIds: string[];
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

type LogEntry = {
  id: number;
  text: string;
  tone: "info" | "good" | "bad" | "event";
};

type FinalResult = {
  rankings: RankingEntry[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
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
  const [now, setNow] = useState<number>(() => Date.now());
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [templates, setTemplates] = useState<RuleTemplate[]>([]);
  const [priceHistory, setPriceHistory] = useState<Record<string, number[]>>(() =>
    initialPriceHistory(),
  );
  const [latestStats, setLatestStats] = useState<Record<string, RoundTradeStats>>({});
  const [finalResult, setFinalResult] = useState<FinalResult | null>(null);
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
        let room: Room | null = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            room = await client.joinOrCreate("game", {
              gameId,
              token: accessToken,
            });
            break;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            // 서버가 중복 Room을 감지하고 폐기한 경우 → 잠깐 뒤 재시도하면 기존 Room에 join됨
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
            round: number;
            maxRound: number;
            roundStartedAt: number;
            roundDeadline: number;
            symbols?: Iterable<SymbolView>;
            players?: Map<string, PlayerView & { holdings: Map<string, number> | Record<string, number> }>;
            revealedHintIds?: Iterable<string>;
          };
          if (!s || !s.symbols || !s.players) return;

          const symbols: SymbolView[] = [];
          for (const sy of s.symbols) {
            symbols.push({
              symbol: sy.symbol,
              price: sy.price,
              prevPrice: sy.prevPrice,
              rose: sy.rose,
              fell: sy.fell,
              lastDeltaPct: sy.lastDeltaPct,
            });
          }

          const players: PlayerView[] = [];
          s.players.forEach((p) => {
            const holdings: Record<string, number> = {};
            const h = p.holdings as unknown;
            if (h && typeof (h as { forEach?: unknown }).forEach === "function") {
              (h as Map<string, number>).forEach((v, k) => {
                holdings[k] = v;
              });
            } else if (h && typeof h === "object") {
              Object.assign(holdings, h);
            }
            players.push({
              userId: p.userId,
              nickname: p.nickname,
              cash: p.cash,
              totalAsset: p.totalAsset,
              rank: p.rank,
              connected: p.connected,
              sessionIndex: p.sessionIndex,
              holdings,
            });
          });
          players.sort((a, b) => a.sessionIndex - b.sessionIndex);

          const revealedHintIds: string[] = [];
          if (s.revealedHintIds) {
            for (const id of s.revealedHintIds) revealedHintIds.push(id);
          }

          setState({
            phase: s.phase,
            round: s.round,
            maxRound: s.maxRound,
            roundStartedAt: s.roundStartedAt,
            roundDeadline: s.roundDeadline,
            symbols,
            players,
            revealedHintIds,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage("rule_templates", (msg: RuleTemplate[]) => {
          setTemplates(msg);
        });

        room.onMessage("round_started", (msg: { round: number; maxRound: number }) => {
          pushLog(`라운드 ${msg.round} / ${msg.maxRound} 시작`, "event");
        });

        room.onMessage(
          "round_ended",
          (msg: {
            round: number;
            newHints?: string[];
            endingPrices?: Record<string, number>;
            volume?: Record<string, { buy: number; sell: number; total: number }>;
            totalHeld?: Record<string, number>;
          }) => {
            pushLog(
              `라운드 ${msg.round} 종료${msg.newHints?.length ? ` · 힌트 +${msg.newHints.length}` : ""}`,
              "info",
            );
            if (msg.endingPrices) {
              setPriceHistory((prev) => {
                const next = { ...prev };
                for (const [sym, price] of Object.entries(msg.endingPrices!)) {
                  next[sym] = [...(prev[sym] ?? [INITIAL_PRICE]), price];
                }
                return next;
              });
            }
            if (msg.volume && msg.totalHeld) {
              const stats: Record<string, RoundTradeStats> = {};
              for (const sym of Object.keys(msg.volume)) {
                stats[sym] = {
                  round: msg.round,
                  volume: msg.volume[sym],
                  totalHeld: msg.totalHeld[sym] ?? 0,
                };
              }
              setLatestStats(stats);
            }
          },
        );

        room.onMessage(
          "game_ended",
          (msg: {
            rankings?: RankingEntry[];
            pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
          }) => {
            pushLog("게임 종료", "event");
            if (msg.rankings) {
              setFinalResult({
                rankings: msg.rankings,
                pointsAwarded: msg.pointsAwarded,
              });
            }
          },
        );

        room.onMessage(
          "trade_accepted",
          (msg: {
            symbol: string;
            side: "buy" | "sell";
            qty: number;
            price: number;
            total: number;
          }) => {
            pushLog(
              `${msg.side === "buy" ? "매수" : "매도"} ${msg.symbol} ${msg.qty}주 @${msg.price} (${msg.total.toLocaleString()}원)`,
              "good",
            );
          },
        );

        room.onMessage("trade_rejected", (msg: { reason: string }) => {
          pushLog(`거래 거부: ${msg.reason}`, "bad");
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
        console.error("[baffle] connect failed:", e);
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
  const timeLeftMs = state ? Math.max(0, state.roundDeadline - now) : 0;
  const totalMs = 120_000;
  const timePct = state && state.phase === "trading" ? Math.min(100, (timeLeftMs / totalMs) * 100) : 0;

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-6 py-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">배틀주식게임</h1>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              {gameId.slice(0, 8)}
            </span>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              room {roomId.slice(0, 8)}
            </span>
          </div>
          {state && (
            <p className="mt-1 text-sm text-zinc-400">
              Round <span className="font-mono text-zinc-200">{state.round}</span> / {state.maxRound}
              {" · phase "}
              <span className="font-mono text-zinc-200">{state.phase}</span>
            </p>
          )}
        </div>
        <ConnectionBadge status={status} />
      </header>

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          게임 서버에 접속 중…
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
            {state.phase === "trading" && (
              <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>라운드 {state.round} 진행 중</span>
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

            <StockGrid
              symbols={state.symbols}
              templates={templates}
              revealedIds={new Set(state.revealedHintIds)}
              priceHistory={priceHistory}
              latestStats={latestStats}
            />
            <TradePanel
              symbols={state.symbols}
              me={me ?? null}
              disabled={state.phase !== "trading"}
              onSubmit={(payload) => roomRef.current?.send("trade", payload)}
            />
          </section>

          <aside className="space-y-4">
            <MyPanel me={me ?? null} />
            <MyHoldings me={me ?? null} symbols={state.symbols} />
            <PlayerList players={state.players} currentUserId={currentUserId} />
            <LogPanel logs={logs} />
          </aside>
        </div>
      )}

      {finalResult && (
        <ResultModal
          rankings={finalResult.rankings}
          templates={templates}
          pointsAwarded={finalResult.pointsAwarded}
          currentUserId={currentUserId}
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

// ---------- 종목 카드 그리드 ----------

const INITIAL_PRICE = 100;
const SYMBOL_IDS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

function initialPriceHistory(): Record<string, number[]> {
  const r: Record<string, number[]> = {};
  for (const s of SYMBOL_IDS) r[s] = [INITIAL_PRICE];
  return r;
}

function StockGrid({
  symbols,
  templates,
  revealedIds,
  priceHistory,
  latestStats,
}: {
  symbols: SymbolView[];
  templates: RuleTemplate[];
  revealedIds: Set<string>;
  priceHistory: Record<string, number[]>;
  latestStats: Record<string, RoundTradeStats>;
}) {
  const byTarget = new Map<string, { rise?: RuleTemplate; fall?: RuleTemplate }>();
  for (const t of templates) {
    const slot = byTarget.get(t.target) ?? {};
    if (t.trigger === "rise") slot.rise = t;
    else slot.fall = t;
    byTarget.set(t.target, slot);
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {symbols.map((sym) => {
        const slot = byTarget.get(sym.symbol) ?? {};
        return (
          <StockCard
            key={sym.symbol}
            symbol={sym}
            history={priceHistory[sym.symbol] ?? [INITIAL_PRICE]}
            rise={slot.rise}
            fall={slot.fall}
            revealedIds={revealedIds}
            latestStats={latestStats[sym.symbol]}
          />
        );
      })}
    </div>
  );
}

function TradePanel({
  symbols,
  me,
  disabled,
  onSubmit,
}: {
  symbols: SymbolView[];
  me: PlayerView | null;
  disabled: boolean;
  onSubmit: (payload: { symbol: string; side: "buy" | "sell"; qty: number }) => void;
}) {
  const [symbol, setSymbol] = useState<string>(symbols[0]?.symbol ?? "A");
  const [qty, setQty] = useState<number>(1);

  const sym = symbols.find((s) => s.symbol === symbol);
  const price = sym?.price ?? 0;
  const total = price * qty;
  const cash = me?.cash ?? 0;
  const holding = me?.holdings?.[symbol] ?? 0;

  const canBuy = !disabled && qty >= 1 && total <= cash;
  const canSell = !disabled && qty >= 1 && holding >= qty;

  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-zinc-400">거래</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-xs text-zinc-400">
          <span className="mb-1">종목</span>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            disabled={disabled}
            className="rounded-md border border-white/10 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100"
          >
            {symbols.map((s) => (
              <option key={s.symbol} value={s.symbol}>
                {s.symbol} ({s.price}원)
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs text-zinc-400">
          <span className="mb-1">수량</span>
          <input
            type="number"
            min={1}
            step={1}
            value={qty}
            onChange={(e) => setQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
            disabled={disabled}
            className="w-24 rounded-md border border-white/10 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100"
          />
        </label>

        <div className="flex-1 min-w-32 text-xs text-zinc-500">
          <div>합계: <span className="font-mono text-zinc-200">{total.toLocaleString()}원</span></div>
          <div>현재 보유: <span className="font-mono text-zinc-200">{holding}주</span></div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onSubmit({ symbol, side: "buy", qty })}
            disabled={!canBuy}
            className={`rounded-md px-4 py-1.5 text-sm font-semibold transition ${
              canBuy
                ? "bg-red-500/80 text-white hover:bg-red-500"
                : "cursor-not-allowed bg-white/5 text-zinc-500"
            }`}
          >
            매수
          </button>
          <button
            type="button"
            onClick={() => onSubmit({ symbol, side: "sell", qty })}
            disabled={!canSell}
            className={`rounded-md px-4 py-1.5 text-sm font-semibold transition ${
              canSell
                ? "bg-blue-500/80 text-white hover:bg-blue-500"
                : "cursor-not-allowed bg-white/5 text-zinc-500"
            }`}
          >
            매도
          </button>
        </div>
      </div>
      {disabled && (
        <p className="mt-2 text-[11px] text-amber-300">
          거래 가능 시간이 아닙니다 (라운드 정산 중).
        </p>
      )}
    </div>
  );
}

function MyHoldings({
  me,
  symbols,
}: {
  me: PlayerView | null;
  symbols: SymbolView[];
}) {
  if (!me) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">보유 종목</h2>
      <ul className="grid grid-cols-4 gap-1.5 text-xs">
        {symbols.map((s) => {
          const q = me.holdings?.[s.symbol] ?? 0;
          return (
            <li
              key={s.symbol}
              className={`flex flex-col items-center rounded-md border px-1 py-1.5 ${
                q > 0 ? "border-cyan-400/40 bg-cyan-500/5" : "border-white/5"
              }`}
            >
              <span className={`font-semibold ${q > 0 ? "text-cyan-100" : "text-zinc-500"}`}>
                {s.symbol}
              </span>
              <span className={`font-mono ${q > 0 ? "text-zinc-100" : "text-zinc-600"}`}>
                {q}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MyPanel({ me }: { me: PlayerView | null }) {
  if (!me) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">내 상태</h2>
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between">
          <dt className="text-zinc-400">현금</dt>
          <dd className="font-mono text-zinc-100">{me.cash.toLocaleString()}원</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-zinc-400">총자산</dt>
          <dd className="font-mono text-cyan-300">{me.totalAsset.toLocaleString()}원</dd>
        </div>
        {me.rank > 0 && (
          <div className="flex justify-between">
            <dt className="text-zinc-400">등수</dt>
            <dd className="font-mono text-zinc-100">{me.rank}위</dd>
          </div>
        )}
      </dl>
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
  const ranked = players.slice().sort((a, b) => b.totalAsset - a.totalAsset);
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-zinc-400">
        플레이어 ({players.length})
      </h2>
      <ol className="space-y-1">
        {ranked.map((p, idx) => {
          const isMe = p.userId === currentUserId;
          return (
            <li
              key={p.userId}
              className={`flex items-center justify-between rounded-md px-2 py-1 text-sm ${
                isMe ? "bg-cyan-500/10 text-cyan-100" : "text-zinc-200"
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
              <span className="font-mono text-xs text-zinc-100">
                {p.totalAsset.toLocaleString()}
              </span>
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
