"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, Room } from "colyseus.js";
import { requestRematch } from "../../../rooms/actions";
import { Tile } from "./Tile";
import { playDraw, playLose, playSubmit, playWin } from "./sound";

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
  connected: boolean;
  score: number;
  usedCount: number;
  blackLeft: number;
  whiteLeft: number;
  submittedThisRound: boolean;
  rematchRequested: boolean;
};

type StateView = {
  phase: "waiting" | "playing" | "ended" | string;
  totalRounds: number;
  currentRound: number;
  turnSeconds: number;
  leaderSide: Side;
  roundPhase: "leader_submit" | "follower_submit" | "resolved" | string;
  leaderColor: "black" | "white" | "";
  followerColor: "black" | "white" | "";
  lastResult: "a_win" | "b_win" | "draw" | "";
  lastRound: number;
  turnStartedAt: number;
  turnDeadline: number;
  winnerId: string;
  endReason: "complete" | "early" | "forfeit" | "";
  players: PlayerView[];
};

type HistoryEntry = {
  round: number;
  leader: Side;
  aTile: number | null;
  bTile: number | null;
  result: "a_win" | "b_win" | "draw" | null;
};

type FinalResult = {
  reason: "complete" | "early" | "forfeit";
  winnerUserId: string | null;
  aScore: number;
  bScore: number;
  history: HistoryEntry[];
  pointsAwarded?: Array<{ userId: string; pointsAwarded: number }>;
};

export function BlackWhiteClient({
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
  const [selected, setSelected] = useState<number | null>(null);
  const [usedTiles, setUsedTiles] = useState<Set<number>>(new Set());
  const [now, setNow] = useState<number>(() => Date.now());
  const [finalResult, setFinalResult] = useState<FinalResult | null>(null);
  const [rematchPending, setRematchPending] = useState(false);
  const [rematchError, setRematchError] = useState<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  const prevResultRef = useRef<string>("");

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
          room = await client.joinOrCreate("blackwhite", { gameId, token: accessToken });
          // 재접속 토큰 저장
          try {
            localStorage.setItem(
              `bw_reconnect_${gameId}`,
              JSON.stringify({ token: room.reconnectionToken, ts: Date.now() }),
            );
          } catch {
            // ignore quota
          }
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
          totalRounds: number;
          currentRound: number;
          turnSeconds: number;
          leaderSide: string;
          roundPhase: string;
          leaderColor: string;
          followerColor: string;
          lastResult: string;
          lastRound: number;
          turnStartedAt: number;
          turnDeadline: number;
          winnerId: string;
          endReason: string;
          players?: Map<string, PlayerView>;
        };
        if (!s) return;
        const players: PlayerView[] = [];
        s.players?.forEach((p) => players.push({ ...p, side: p.side as Side }));
        players.sort((a) => (a.side === "a" ? -1 : 1));
        setState({
          phase: s.phase,
          totalRounds: s.totalRounds,
          currentRound: s.currentRound,
          turnSeconds: s.turnSeconds,
          leaderSide: s.leaderSide as Side,
          roundPhase: s.roundPhase as StateView["roundPhase"],
          leaderColor: s.leaderColor as StateView["leaderColor"],
          followerColor: s.followerColor as StateView["followerColor"],
          lastResult: s.lastResult as StateView["lastResult"],
          lastRound: s.lastRound,
          turnStartedAt: s.turnStartedAt,
          turnDeadline: s.turnDeadline,
          winnerId: s.winnerId,
          endReason: s.endReason as StateView["endReason"],
          players,
        });
      };

      room.onStateChange(syncView);
      syncView();

      room.onMessage("round_started", () => {
        setSelected(null);
      });

      room.onMessage(
        "round_resolved",
        (msg: { result: "a_win" | "b_win" | "draw" }) => {
          const me = (room.state as unknown as { players?: Map<string, PlayerView> }).players;
          let detectedSide: Side | null = null;
          me?.forEach((p) => {
            if (p.userId === currentUserId) detectedSide = p.side as Side;
          });
          const k = `${msg.result}@${Date.now()}`;
          if (prevResultRef.current === k) return;
          prevResultRef.current = k;
          if (msg.result === "draw") {
            playDraw();
          } else {
            const iWon =
              (msg.result === "a_win" && detectedSide === "a") ||
              (msg.result === "b_win" && detectedSide === "b");
            if (iWon) playWin();
            else playLose();
          }
        },
      );

      room.onMessage(
        "game_ended",
        (msg: FinalResult) => {
          setFinalResult(msg);
        },
      );

      room.onMessage("rematch_update", () => {
        // UI는 state.players.rematchRequested 플래그로 반영됨.
      });

      room.onMessage("submit_rejected", (msg: { reason: string }) => {
        alert(msg.reason);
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
        console.error("[blackwhite] connect failed:", e);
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
  }, [gameId, accessToken, colyseusUrl, alreadyEnded, currentUserId]);

  const me = state?.players.find((p) => p.userId === currentUserId);
  const opponent = state?.players.find((p) => p.userId !== currentUserId);
  const mySide: Side = me?.side ?? "a";
  const isLeader = state ? state.leaderSide === mySide : false;

  const canSubmit = useMemo(() => {
    if (!state || !me) return false;
    if (state.phase !== "playing") return false;
    if (me.submittedThisRound) return false;
    if (state.roundPhase === "leader_submit" && !isLeader) return false;
    if (state.roundPhase === "follower_submit" && isLeader) return false;
    return selected !== null;
  }, [state, me, selected, isLeader]);

  const timeLeftMs =
    state && state.phase === "playing" ? Math.max(0, state.turnDeadline - now) : 0;
  const timePct =
    state && state.phase === "playing"
      ? Math.min(100, (timeLeftMs / (state.turnSeconds * 1000)) * 100)
      : 0;

  const onSelect = (tile: number) => {
    if (!me || me.submittedThisRound || state?.phase !== "playing") return;
    if (usedTiles.has(tile)) return;
    if (state.roundPhase === "leader_submit" && !isLeader) return;
    if (state.roundPhase === "follower_submit" && isLeader) return;
    setSelected((cur) => (cur === tile ? null : tile));
  };

  const onSubmit = () => {
    if (selected === null) return;
    const room = roomRef.current;
    if (!room) return;
    room.send("submit", { tile: selected });
    playSubmit();
    setUsedTiles((cur) => new Set(cur).add(selected));
    setSelected(null);
  };

  const onRematchLocal = () => {
    const room = roomRef.current;
    if (!room) return;
    room.send("rematch", {});
  };

  const bothRematch = useMemo(() => {
    if (!state) return false;
    return state.players.length === 2 && state.players.every((p) => p.rematchRequested);
  }, [state]);

  // 양쪽 재대결 수락 → 호스트(side='a') 쪽에서 새 방 생성 서버액션 호출
  useEffect(() => {
    if (!bothRematch || rematchPending) return;
    if (mySide !== "a") return;
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      setRematchPending(true);
      try {
        const r = await requestRematch(roomId);
        if (cancelled) return;
        if (!r.ok) {
          setRematchError(r.error);
          setRematchPending(false);
        }
        // 성공 시 서버액션이 redirect — 여기 이후 코드 실행 안 됨.
      } catch (e) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("NEXT_REDIRECT")) return;
        setRematchError(msg);
        setRematchPending(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bothRematch, mySide, roomId, rematchPending]);

  // 상대 쪽: 새 세션이 시작되면 /game/<newSessionId>로 이동되지만, 대기 상태 표시
  // (실제 이동은 상대방의 /rooms/[roomId] 리다이렉트 흐름으로 처리 — Phase D에서 완성)

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-3 py-4 sm:px-6 sm:py-6">
      <header className="mb-3 flex items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-zinc-50">흑과 백</h1>
            <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              {gameId.slice(0, 8)}
            </span>
          </div>
          {state && (
            <p className="mt-1 text-xs text-zinc-400">
              phase <span className="font-mono text-zinc-200">{state.phase}</span>
              {state.currentRound > 0 && (
                <>
                  {" · "}round{" "}
                  <span className="font-mono text-zinc-200">
                    {state.currentRound}/{state.totalRounds}
                  </span>
                </>
              )}
            </p>
          )}
        </div>
        <ConnBadge status={status} />
      </header>

      {status === "connecting" && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-6 text-sm text-zinc-400">
          흑과 백 서버에 접속 중…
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
        <>
          {/* 상대 영역 (상단) */}
          <OpponentPanel opponent={opponent} isLeader={state.leaderSide !== mySide} state={state} />

          {/* 중앙 판 */}
          <BoardPanel
            state={state}
            me={me}
            opponent={opponent}
            mySide={mySide}
            timePct={timePct}
            timeLeftMs={timeLeftMs}
          />

          {/* 내 타일 영역 (하단) */}
          <MyPanel
            state={state}
            me={me}
            selected={selected}
            usedTiles={usedTiles}
            onSelect={onSelect}
            isLeader={isLeader}
          />

          <div className="sticky bottom-3 z-10 mt-3 rounded-xl border border-white/10 bg-zinc-900/90 p-3 backdrop-blur">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs text-zinc-400">
                {state.phase !== "playing"
                  ? "—"
                  : me?.submittedThisRound
                    ? "상대 제출 대기 중"
                    : state.roundPhase === "leader_submit" && !isLeader
                      ? "선 플레이어 제출 대기"
                      : state.roundPhase === "follower_submit" && isLeader
                        ? "후 플레이어 제출 대기"
                        : selected !== null
                          ? `타일 ${selected} 선택됨 — 제출 가능`
                          : "타일을 선택하세요"}
              </div>
              <button
                type="button"
                onClick={onSubmit}
                disabled={!canSubmit}
                className={`rounded-full px-6 py-2 text-sm font-bold transition ${
                  canSubmit
                    ? "bg-emerald-500 text-black shadow-lg shadow-emerald-500/30 hover:bg-emerald-400 active:scale-95"
                    : "bg-white/5 text-zinc-600"
                }`}
              >
                제출
              </button>
            </div>
          </div>
        </>
      )}

      {finalResult && state && (
        <FinalModal
          result={finalResult}
          currentUserId={currentUserId}
          players={state.players}
          onRematch={onRematchLocal}
          mePlayer={me}
          opponentPlayer={opponent}
          bothRematch={bothRematch}
          rematchPending={rematchPending}
          rematchError={rematchError}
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

function OpponentPanel({
  opponent,
  isLeader,
  state,
}: {
  opponent?: PlayerView;
  isLeader: boolean;
  state: StateView;
}) {
  return (
    <div className="mb-3 rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-zinc-100">
              {opponent?.nickname ?? "상대 대기"}
            </span>
            {isLeader && state.phase === "playing" && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                선
              </span>
            )}
            {opponent && !opponent.connected && (
              <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-300">
                연결 끊김
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            점수 <span className="font-mono text-zinc-100">{opponent?.score ?? 0}</span>
            {" · "}사용 {opponent?.usedCount ?? 0}/9
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {opponent &&
            Array.from({ length: opponent.blackLeft }).map((_, i) => (
              <Tile key={`b${i}`} color="black" faceDown size="sm" />
            ))}
          {opponent &&
            Array.from({ length: opponent.whiteLeft }).map((_, i) => (
              <Tile key={`w${i}`} color="white" faceDown size="sm" />
            ))}
        </div>
      </div>
    </div>
  );
}

function BoardPanel({
  state,
  me,
  opponent,
  mySide,
  timePct,
  timeLeftMs,
}: {
  state: StateView;
  me?: PlayerView;
  opponent?: PlayerView;
  mySide: Side;
  timePct: number;
  timeLeftMs: number;
}) {
  const leaderPlayer = state.leaderSide === mySide ? me : opponent;
  const followerPlayer = state.leaderSide === mySide ? opponent : me;
  const resultLabel = (() => {
    if (state.roundPhase !== "resolved" || !state.lastResult) return null;
    if (state.lastResult === "draw") return { text: "무", cls: "text-zinc-300" };
    const iWon =
      (state.lastResult === "a_win" && mySide === "a") ||
      (state.lastResult === "b_win" && mySide === "b");
    return iWon
      ? { text: "승", cls: "text-emerald-300" }
      : { text: "패", cls: "text-rose-300" };
  })();

  return (
    <div className="rounded-xl border border-white/10 bg-gradient-to-b from-zinc-900/60 to-zinc-950/80 p-4">
      {/* 타이머 */}
      <div className="mb-3">
        <div className="flex items-center justify-between text-xs text-zinc-400">
          <span>
            라운드{" "}
            <span className="font-mono text-zinc-200">
              {state.currentRound || "—"}/{state.totalRounds}
            </span>
          </span>
          <span className="font-mono">
            {state.phase === "playing" ? `${(timeLeftMs / 1000).toFixed(1)}s` : "—"}
          </span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div
            className={`h-full transition-all duration-200 ${
              timePct > 40 ? "bg-emerald-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
            }`}
            style={{ width: `${timePct}%` }}
          />
        </div>
      </div>

      {/* 중앙 판: 선 왼쪽 / 후 오른쪽 */}
      <div className="flex items-center justify-center gap-6 py-6">
        <div className="flex flex-col items-center gap-1">
          <span className="text-[10px] uppercase tracking-widest text-amber-300">선</span>
          {state.leaderColor ? (
            <Tile color={state.leaderColor as "black" | "white"} faceDown size="lg" />
          ) : (
            <div className="flex h-24 w-16 items-center justify-center rounded-md border border-dashed border-white/10 text-zinc-600">
              ?
            </div>
          )}
          <span className="text-xs text-zinc-400">{leaderPlayer?.nickname ?? ""}</span>
        </div>
        <div className="text-2xl font-bold text-zinc-600">VS</div>
        <div className="flex flex-col items-center gap-1">
          <span className="text-[10px] uppercase tracking-widest text-zinc-400">후</span>
          {state.followerColor ? (
            <Tile color={state.followerColor as "black" | "white"} faceDown size="lg" />
          ) : (
            <div className="flex h-24 w-16 items-center justify-center rounded-md border border-dashed border-white/10 text-zinc-600">
              ?
            </div>
          )}
          <span className="text-xs text-zinc-400">{followerPlayer?.nickname ?? ""}</span>
        </div>
      </div>

      {resultLabel && (
        <div className="mt-2 flex items-center justify-center">
          <span className={`text-5xl font-black ${resultLabel.cls} drop-shadow-lg`}>
            {resultLabel.text}
          </span>
        </div>
      )}

      {state.phase === "waiting" && (
        <p className="mt-2 text-center text-xs text-zinc-500">상대 접속 대기 중…</p>
      )}
    </div>
  );
}

function MyPanel({
  state,
  me,
  selected,
  usedTiles,
  onSelect,
  isLeader,
}: {
  state: StateView;
  me?: PlayerView;
  selected: number | null;
  usedTiles: Set<number>;
  onSelect: (t: number) => void;
  isLeader: boolean;
}) {
  if (!me) return null;
  const disabled =
    state.phase !== "playing" ||
    me.submittedThisRound ||
    (state.roundPhase === "leader_submit" && !isLeader) ||
    (state.roundPhase === "follower_submit" && isLeader);

  return (
    <div className="mt-3 rounded-xl border border-white/10 bg-zinc-900/40 p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-emerald-200">{me.nickname}</span>
          {isLeader && state.phase === "playing" && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
              선
            </span>
          )}
          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
            나
          </span>
        </div>
        <div className="text-xs text-zinc-400">
          점수 <span className="font-mono text-zinc-100">{me.score}</span>
          {" · "}사용 {me.usedCount}/9
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
          <Tile
            key={n}
            number={n}
            color={n % 2 === 0 ? "black" : "white"}
            used={usedTiles.has(n)}
            selected={selected === n}
            disabled={disabled}
            onClick={() => onSelect(n)}
          />
        ))}
      </div>
    </div>
  );
}

function FinalModal({
  result,
  currentUserId,
  players,
  onRematch,
  mePlayer,
  opponentPlayer,
  bothRematch,
  rematchPending,
  rematchError,
}: {
  result: FinalResult;
  currentUserId: string;
  players: PlayerView[];
  onRematch: () => void;
  mePlayer?: PlayerView;
  opponentPlayer?: PlayerView;
  bothRematch: boolean;
  rematchPending: boolean;
  rematchError: string | null;
}) {
  const aPlayer = players.find((p) => p.side === "a");
  const bPlayer = players.find((p) => p.side === "b");
  const aName = aPlayer?.nickname ?? "선수1";
  const bName = bPlayer?.nickname ?? "선수2";
  const nameOfSide = (side: "a" | "b") => (side === "a" ? aName : bName);
  void players;
  const myWin = result.winnerUserId === currentUserId;
  const isDraw = result.winnerUserId === null;
  const title = isDraw
    ? "무승부"
    : result.reason === "forfeit"
      ? myWin
        ? "기권승"
        : "기권패"
      : myWin
        ? "승리"
        : "패배";
  const titleCls = isDraw
    ? "text-zinc-200"
    : myWin
      ? "text-emerald-300"
      : "text-rose-300";

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 p-6">
        <h2 className={`mb-1 text-3xl font-black ${titleCls}`}>{title}</h2>
        <p className="mb-4 text-xs text-zinc-400">
          {result.reason === "complete" ? "9라운드 완료" : result.reason === "early" ? "조기 종료" : "상대 연결 끊김"}
          {" · "}
          <span className="font-mono">
            {result.aScore} : {result.bScore}
          </span>
        </p>

        <div className="mb-4 max-h-60 overflow-y-auto rounded-md border border-white/5 bg-black/20">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-zinc-900/90 text-zinc-500">
              <tr>
                <th className="px-2 py-1">R</th>
                <th className="px-2 py-1">선</th>
                <th className="truncate px-2 py-1">{aName}</th>
                <th className="truncate px-2 py-1">{bName}</th>
                <th className="px-2 py-1">승자</th>
              </tr>
            </thead>
            <tbody>
              {result.history.map((h) => (
                <tr key={h.round} className="border-t border-white/5">
                  <td className="px-2 py-1 font-mono text-zinc-300">{h.round}</td>
                  <td className="px-2 py-1 text-amber-300">{nameOfSide(h.leader)}</td>
                  <td className="px-2 py-1 font-mono text-zinc-100">{h.aTile ?? "—"}</td>
                  <td className="px-2 py-1 font-mono text-zinc-100">{h.bTile ?? "—"}</td>
                  <td className="px-2 py-1 text-zinc-300">
                    {h.result === "a_win"
                      ? aName
                      : h.result === "b_win"
                        ? bName
                        : h.result === "draw"
                          ? "무"
                          : "—"}
                  </td>
                </tr>
              ))}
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
            {mePlayer?.rematchRequested ? "나 ✓" : "나"}{" · "}
            {opponentPlayer?.rematchRequested ? "상대 ✓" : "상대"}
          </span>
          {bothRematch && (
            <span className="text-emerald-300">
              {rematchPending ? "새 방 생성 중…" : "양쪽 수락"}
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
            disabled={mePlayer?.rematchRequested || rematchPending}
            className={`flex-1 rounded-md py-2 text-center text-sm font-semibold transition ${
              mePlayer?.rematchRequested || rematchPending
                ? "bg-white/5 text-zinc-600"
                : "bg-emerald-500 text-black hover:bg-emerald-400"
            }`}
          >
            {mePlayer?.rematchRequested ? "대기 중…" : "재대결"}
          </button>
        </div>
      </div>
    </div>
  );
}
