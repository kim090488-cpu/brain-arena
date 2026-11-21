"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";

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
};

type ConnStatus = "connecting" | "connected" | "error" | "ended";

type LogEntry = {
  id: number;
  text: string;
  tone: "info" | "good" | "bad" | "event";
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
            roundStartedAt: number;
            roundDeadline: number;
            symbols?: Iterable<SymbolView>;
            players?: Map<string, PlayerView & { holdings: Map<string, number> | Record<string, number> }>;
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

          setState({
            phase: s.phase,
            round: s.round,
            maxRound: s.maxRound,
            roundStartedAt: s.roundStartedAt,
            roundDeadline: s.roundDeadline,
            symbols,
            players,
          });
        };

        room.onStateChange(syncView);
        syncView();

        room.onMessage("round_started", (msg: { round: number; maxRound: number }) => {
          pushLog(`라운드 ${msg.round} / ${msg.maxRound} 시작`, "event");
        });

        room.onMessage("round_ended", (msg: { round: number }) => {
          pushLog(`라운드 ${msg.round} 종료`, "info");
        });

        room.onMessage("game_ended", () => {
          pushLog("게임 종료", "event");
        });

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
            <h1 className="text-xl font-semibold text-zinc-50">배플주식게임</h1>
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

            <SymbolTable symbols={state.symbols} />
            <div className="rounded-xl border border-dashed border-white/10 bg-zinc-900/20 p-6 text-center text-xs text-zinc-500">
              거래 UI는 Phase 6에서 구현.
            </div>
          </section>

          <aside className="space-y-4">
            <MyPanel me={me ?? null} />
            <PlayerList players={state.players} currentUserId={currentUserId} />
            <LogPanel logs={logs} />
          </aside>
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
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${cls}`}>{label}</span>;
}

function SymbolTable({ symbols }: { symbols: SymbolView[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-zinc-900/40">
      <table className="w-full text-sm">
        <thead className="bg-white/5 text-xs uppercase tracking-wider text-zinc-400">
          <tr>
            <th className="px-3 py-2 text-left">종목</th>
            <th className="px-3 py-2 text-right">현재가</th>
            <th className="px-3 py-2 text-right">전라운드</th>
            <th className="px-3 py-2 text-right">변동</th>
          </tr>
        </thead>
        <tbody>
          {symbols.map((s) => {
            const deltaCls =
              s.rose ? "text-red-400" : s.fell ? "text-blue-400" : "text-zinc-400";
            return (
              <tr key={s.symbol} className="border-t border-white/5">
                <td className="px-3 py-2 font-semibold text-zinc-100">{s.symbol}</td>
                <td className="px-3 py-2 text-right font-mono text-zinc-100">{s.price}</td>
                <td className="px-3 py-2 text-right font-mono text-zinc-500">{s.prevPrice}</td>
                <td className={`px-3 py-2 text-right font-mono ${deltaCls}`}>
                  {s.rose ? "▲" : s.fell ? "▼" : "—"}
                  {s.lastDeltaPct !== 0 ? ` ${s.lastDeltaPct > 0 ? "+" : ""}${s.lastDeltaPct}%` : ""}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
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
