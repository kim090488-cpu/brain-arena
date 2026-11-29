"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelQuickMatch,
  checkQuickMatch,
  joinQuickMatch,
} from "../rooms/actions";

type Props = {
  gameType:
    | "baffle_v1"
    | "wallgo_v1"
    | "sniper_v1"
    | "russian_v1"
    | "cubecount_v1"
    | "pixel_v1"
    | "blackwhite_v1"
    | "archery_v1"
    | "point_omok_v1"
    | "unknown_v1"
    | "tower_equation_v1";
  label: string;
};

/**
 * 빠른 매칭 버튼 (흑과 백, 수식 양궁 1v1).
 * 클릭 → joinQuickMatch 서버액션:
 *   - redirect(서버액션 내부): 상대가 이미 큐에 있어서 매칭 성공 → 게임 화면으로 이동
 *   - 'waiting': 큐에 들어감. 2초 간격으로 checkQuickMatch 폴링. 매칭되면 서버액션이 redirect.
 */
export function QuickMatchButton({ gameType, label }: Props) {
  const [waiting, setWaiting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (tickRef.current) clearInterval(tickRef.current);
    pollRef.current = null;
    tickRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopPolling();
      if (waiting) void cancelQuickMatch(gameType);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onStart = async () => {
    setError(null);
    setElapsed(0);
    setWaiting(true);
    try {
      const r = await joinQuickMatch(gameType);
      if (r.status === "error") {
        setWaiting(false);
        setError(r.error);
        return;
      }
      tickRef.current = setInterval(() => setElapsed((n) => n + 1), 1000);
      pollRef.current = setInterval(async () => {
        try {
          await checkQuickMatch(gameType);
        } catch {
          /* ignore */
        }
      }, 2000);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("NEXT_REDIRECT")) {
        setWaiting(false);
        setError(msg);
      }
    }
  };

  const onCancel = async () => {
    stopPolling();
    setWaiting(false);
    setElapsed(0);
    try {
      await cancelQuickMatch(gameType);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="flex flex-col gap-1">
      {waiting ? (
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-white/20 bg-black/40 px-4 py-2 text-sm font-semibold text-zinc-100 transition hover:bg-black/60"
        >
          {label} 매칭 취소 ({elapsed}s)
        </button>
      ) : (
        <button
          type="button"
          onClick={onStart}
          className="rounded-md border border-white/30 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100 shadow transition hover:bg-zinc-800"
        >
          {label} 빠른 매칭
        </button>
      )}
      {error && <p className="text-xs text-rose-300">매칭 실패: {error}</p>}
    </div>
  );
}
