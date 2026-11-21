"use client";

import { useEffect, useMemo, useState } from "react";

/**
 * 진행 중인 미니게임 세션 뷰. 서버 `minigame_started` 메시지에서 올라오는 값.
 * 각 미니게임 종류에 따라 problem 스키마가 달라지므로 unknown 유지.
 */
export type MinigameSessionView = {
  sessionId: string;
  type: "deduction" | "memory" | "math" | "pattern" | "logic" | string;
  problem: unknown;
  participants: string[];
  startedAt: number;
  deadline: number;
  totalMs: number;
};

export type MinigameResultView = {
  sessionId: string;
  type: string;
  cause: "timeout" | "all_submitted";
  correctAnswer: unknown;
  results: Array<{
    userId: string;
    nickname: string;
    submitted: unknown;
    elapsedMs: number;
    correct: boolean;
    score: number;
    detail: string;
    newScore: number;
  }>;
};

type Props = {
  session: MinigameSessionView;
  result: MinigameResultView | null;    // 결과가 들어오면 "채점 화면"으로 전환
  currentUserId: string;
  onSubmit: (answer: unknown) => void;
  now: number;
};

const TITLE_MAP: Record<string, string> = {
  deduction: "숫자 추리",
  memory: "기억력",
  math: "암산",
  pattern: "패턴 찾기",
  logic: "논리 추론",
};

/**
 * Phase 5-A: 공통 모달 뼈대. 타입별 UI는 B1~B5에서 하나씩 채움.
 * 지금은 placeholder 엔진용 "확인" 버튼 UI만.
 */
export function MinigameModal({ session, result, currentUserId, onSubmit, now }: Props) {
  const isParticipant = session.participants.includes(currentUserId);
  const timeLeftMs = Math.max(0, session.deadline - now);
  const timePct = Math.min(100, (timeLeftMs / session.totalMs) * 100);
  const title = TITLE_MAP[session.type] ?? session.type;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
      <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between px-6 pt-5">
          <div>
            <div className="text-xs uppercase tracking-widest text-cyan-400">미니게임</div>
            <h2 className="text-xl font-bold text-zinc-50">{title}</h2>
          </div>
          {!result && (
            <div className="text-right font-mono text-sm text-zinc-300">
              {(timeLeftMs / 1000).toFixed(1)}s
            </div>
          )}
        </div>

        {!result && (
          <div className="mx-6 mt-3 h-1.5 overflow-hidden rounded-full bg-white/5">
            <div
              className={`h-full transition-all duration-100 ${
                timePct > 40 ? "bg-cyan-500" : timePct > 15 ? "bg-amber-400" : "bg-red-500"
              }`}
              style={{ width: `${timePct}%` }}
            />
          </div>
        )}

        <div className="px-6 pb-6 pt-5">
          {result ? (
            <ResultView result={result} currentUserId={currentUserId} />
          ) : (
            <MinigameBody
              session={session}
              isParticipant={isParticipant}
              onSubmit={onSubmit}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function MinigameBody({
  session,
  isParticipant,
  onSubmit,
}: {
  session: MinigameSessionView;
  isParticipant: boolean;
  onSubmit: (answer: unknown) => void;
}) {
  if (!isParticipant) {
    return (
      <div className="rounded-md border border-white/10 bg-white/5 p-4 text-sm text-zinc-400">
        다른 플레이어가 미니게임을 진행 중입니다.
      </div>
    );
  }

  switch (session.type) {
    // B1~B5에서 case 추가. 지금은 placeholder 하나.
    default:
      return <PlaceholderBody onSubmit={onSubmit} />;
  }
}

function PlaceholderBody({ onSubmit }: { onSubmit: (answer: unknown) => void }) {
  const [submitted, setSubmitted] = useState(false);
  const handle = () => {
    if (submitted) return;
    setSubmitted(true);
    onSubmit("pass");
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-300">
        미니게임 문제 영역 (Phase 5-B에서 실제 문제로 교체).
        지금은 뼈대만 연결된 상태입니다.
      </p>
      <button
        type="button"
        onClick={handle}
        disabled={submitted}
        className={`w-full rounded-md py-2.5 text-sm font-semibold transition ${
          submitted
            ? "cursor-not-allowed bg-white/5 text-zinc-500"
            : "bg-cyan-500 text-black hover:bg-cyan-400"
        }`}
      >
        {submitted ? "제출됨" : "확인"}
      </button>
    </div>
  );
}

function ResultView({
  result,
  currentUserId,
}: {
  result: MinigameResultView;
  currentUserId: string;
}) {
  const me = useMemo(
    () => result.results.find((r) => r.userId === currentUserId),
    [result.results, currentUserId],
  );
  return (
    <div className="space-y-3">
      <div className="text-xs uppercase tracking-widest text-zinc-500">결과</div>
      <ul className="space-y-1.5">
        {result.results.map((r) => {
          const isMe = r.userId === currentUserId;
          return (
            <li
              key={r.userId}
              className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${
                isMe ? "bg-cyan-500/10 text-cyan-100" : "bg-white/5 text-zinc-200"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{r.nickname}</span>
                {isMe && (
                  <span className="rounded bg-cyan-500/20 px-1 py-0 text-[10px] text-cyan-300">
                    나
                  </span>
                )}
                <span
                  className={`rounded px-1.5 py-0 text-[10px] ${
                    r.correct
                      ? "bg-green-500/20 text-green-200"
                      : "bg-red-500/20 text-red-200"
                  }`}
                >
                  {r.correct ? "정답" : "오답"}
                </span>
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <span>{(r.elapsedMs / 1000).toFixed(1)}s</span>
                <span className="font-mono text-zinc-100">+{r.score}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {me && (
        <p className="rounded-md bg-white/5 px-3 py-2 text-xs text-zinc-300">
          {me.correct
            ? `정답! +${me.score}점`
            : `아쉽네요. ${me.detail || "다음 기회에"}`}
        </p>
      )}
    </div>
  );
}

/** 모달에서 쓰는 useNow 훅 — GameClient가 이미 now를 들고 있어서 외부에서 받음. */
export function useIntervalNow(active: boolean, intervalMs = 100) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [active, intervalMs]);
  return now;
}
