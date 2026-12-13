"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { addBotToRoom, leaveRoom, startGame, toggleReady } from "../actions";
import type { RoomInfo, RoomPlayerRow } from "./page";

type Props = {
  room: RoomInfo;
  initialPlayers: RoomPlayerRow[];
  currentUserId: string;
  initialError?: string | null;
};

export function RoomClient({ room, initialPlayers, currentUserId, initialError }: Props) {
  const router = useRouter();
  const [players, setPlayers] = useState<RoomPlayerRow[]>(initialPlayers);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(initialError ?? null);

  const me = players.find((p) => p.user_id === currentUserId);
  const isHost = room.host_id === currentUserId;
  const allReady =
    players.length >= 2 && players.every((p) => p.is_ready || p.user_id === room.host_id);

  // Realtime 구독: room_players 변경 감지.
  //   - 세션 토큰을 명시적으로 realtime에 세팅한 뒤 subscribe (타이밍 race 방지)
  //   - 이벤트 수신 시 전체 재쿼리 (profile JOIN 포함, payload PK 신뢰 안 함)
  //   - revalidatePath와의 레이스는 toggleReady 쪽에서 제거함
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const reloadAll = async () => {
      const { data: raw } = await supabase
        .from("room_players")
        .select(
          `room_id, user_id, seat_index, is_ready, joined_at,
           profile:profiles!room_players_user_id_fkey(username, avatar_url, level)`,
        )
        .eq("room_id", room.id)
        .order("seat_index", { ascending: true });
      if (!cancelled) {
        setPlayers((raw as unknown as RoomPlayerRow[] | null) ?? []);
      }
    };

    const init = async () => {
      // 1) 세션 명시 로드 (Realtime이 unauth 상태로 subscribe되는 걸 방지)
      const { data: sessionData } = await supabase.auth.getSession();
      if (cancelled) return;
      if (sessionData.session?.access_token) {
        await supabase.realtime.setAuth(sessionData.session.access_token);
        if (cancelled) return;
      }

      // 2) 채널 구독
      channel = supabase
        .channel(`room:${room.id}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "room_players",
            filter: `room_id=eq.${room.id}`,
          },
          (payload) => {
            console.log("[realtime] room_players event:", payload.eventType);
            void reloadAll();
          },
        )
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "rooms",
            filter: `id=eq.${room.id}`,
          },
          async (payload) => {
            console.log("[realtime] rooms UPDATE:", payload.new);
            const next = payload.new as { status: string };
            if (next.status !== "in_game") {
              console.log("[realtime] rooms status !== in_game:", next.status);
              return;
            }

            const { data: session, error } = await supabase
              .from("game_sessions")
              .select("id")
              .eq("room_id", room.id)
              .is("ended_at", null)
              .order("started_at", { ascending: false })
              .limit(1)
              .maybeSingle();

            console.log("[realtime] game_sessions lookup:", { session, error });

            if (session?.id) {
              console.log("[realtime] navigating to /game/" + session.id);
              router.push(`/game/${session.id}`);
            } else {
              console.warn("[realtime] no game_sessions row for room.id=" + room.id);
            }
          },
        )
        .subscribe((status, err) => {
          console.log("[realtime] channel status:", status, err ?? "");
        });
    };

    void init();

    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [room.id, router]);

  const handleToggleReady = () => {
    if (!me) return;
    startTransition(async () => {
      await toggleReady(room.id, !me.is_ready);
    });
  };

  const handleLeave = () => {
    if (!confirm("정말 방에서 나가시겠습니까?")) return;
    startTransition(async () => {
      await leaveRoom(room.id);
    });
  };

  const handleStart = () => {
    startTransition(async () => {
      await startGame(room.id);
    });
  };

  const handleAddBot = () => {
    startTransition(async () => {
      const r = await addBotToRoom(room.id);
      if (!r.ok) setError(r.error);
    });
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      alert("코드 복사에 실패했습니다: " + room.code);
    }
  };

  // seat_index 기준으로 채워진 슬롯 + 빈 슬롯 렌더
  const slots = Array.from({ length: room.max_players }, (_, idx) => {
    return players.find((p) => p.seat_index === idx) ?? null;
  });

  const gameMeta: Record<string, { label: string; cls: string }> = {
    baffle_v1: { label: "배틀주식", cls: "bg-cyan-500/10 text-cyan-300 border-cyan-400/30" },
    wallgo_v1: { label: "벽바둑", cls: "bg-amber-500/10 text-amber-300 border-amber-400/30" },
    sniper_v1: { label: "스나이퍼 홀덤", cls: "bg-rose-500/10 text-rose-300 border-rose-400/30" },
    russian_v1: { label: "러시안 룰렛", cls: "bg-purple-500/10 text-purple-300 border-purple-400/30" },
    cubecount_v1: { label: "큐브 세기", cls: "bg-emerald-500/10 text-emerald-300 border-emerald-400/30" },
    pixel_v1: { label: "픽셀 넘버", cls: "bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-400/30" },
    blackwhite_v1: { label: "흑과 백", cls: "bg-white/5 text-zinc-100 border-white/20" },
    archery_v1: { label: "수식 양궁", cls: "bg-amber-500/10 text-amber-200 border-amber-400/30" },
    point_omok_v1: { label: "포인트 오목", cls: "bg-indigo-500/10 text-indigo-200 border-indigo-400/30" },
    unknown_v1: { label: "언노운", cls: "bg-teal-500/10 text-teal-200 border-teal-400/30" },
    tower_equation_v1: { label: "수식 타워", cls: "bg-orange-500/10 text-orange-200 border-orange-400/30" },
  };
  const game = gameMeta[room.game_type] ?? {
    label: room.game_type,
    cls: "bg-white/5 text-zinc-300 border-white/10",
  };

  return (
    <div className="mx-auto w-full max-w-5xl flex-1 px-6 py-8">
      {/* 헤더 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold text-zinc-50">{room.name}</h1>
            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${game.cls}`}>
              {game.label}
            </span>
          </div>
          <p className="mt-1 text-sm text-zinc-400">
            {players.length} / {room.max_players} 명 대기 중
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-md border border-white/10 bg-zinc-900/40 px-3 py-2">
            <span className="text-xs text-zinc-400">초대 코드</span>
            <code className="font-mono text-base tracking-widest text-cyan-300">{room.code}</code>
            <button
              type="button"
              onClick={copyCode}
              className="rounded bg-white/10 px-2 py-0.5 text-xs text-zinc-200 hover:bg-white/20"
            >
              {copied ? "복사됨" : "복사"}
            </button>
          </div>
        </div>
      </div>

      {/* 참가자 슬롯 */}
      <ul className="mb-8 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {slots.map((player, idx) => {
          if (!player) {
            return (
              <li
                key={idx}
                className="flex h-24 items-center justify-center rounded-xl border border-dashed border-white/10 text-sm text-zinc-500"
              >
                빈 자리
              </li>
            );
          }
          const isMe = player.user_id === currentUserId;
          const playerIsHost = player.user_id === room.host_id;
          return (
            <li
              key={player.user_id}
              className={`flex h-24 items-center justify-between rounded-xl border p-4 transition ${
                isMe
                  ? "border-cyan-400/50 bg-cyan-500/5"
                  : "border-white/10 bg-zinc-900/40"
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-sm font-medium text-zinc-200">
                  {player.profile?.username?.slice(0, 2).toUpperCase() ?? "??"}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-zinc-50">
                      {player.profile?.username ?? "unknown"}
                    </span>
                    {playerIsHost && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        방장
                      </span>
                    )}
                    {isMe && (
                      <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                        나
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400">Lv.{player.profile?.level ?? 1}</div>
                </div>
              </div>
              <div
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  playerIsHost
                    ? "bg-amber-500/20 text-amber-300"
                    : player.is_ready
                      ? "bg-green-500/20 text-green-300"
                      : "bg-white/5 text-zinc-400"
                }`}
              >
                {playerIsHost ? "방장" : player.is_ready ? "준비 완료" : "대기 중"}
              </div>
            </li>
          );
        })}
      </ul>

      {/* 액션 버튼 */}
      <div className="flex flex-wrap justify-between gap-3 border-t border-white/5 pt-6">
        <button
          type="button"
          onClick={handleLeave}
          disabled={pending}
          className="rounded-md border border-white/10 px-4 py-2 text-sm text-zinc-300 transition hover:bg-white/5 disabled:opacity-50"
        >
          방 나가기
        </button>

        <div className="flex gap-2">
          {!isHost && (
            <button
              type="button"
              onClick={handleToggleReady}
              disabled={pending}
              className={`rounded-md px-5 py-2 text-sm font-semibold transition disabled:opacity-50 ${
                me?.is_ready
                  ? "bg-white/10 text-zinc-200 hover:bg-white/20"
                  : "bg-cyan-500 text-black hover:bg-cyan-400"
              }`}
            >
              {me?.is_ready ? "준비 취소" : "준비 완료"}
            </button>
          )}
          {isHost && players.length < room.max_players && (
            <button
              type="button"
              onClick={handleAddBot}
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-md border border-purple-400/40 bg-purple-500/10 px-4 py-2 text-sm font-medium text-purple-200 transition hover:bg-purple-500/20 disabled:opacity-50"
              title="AI 봇을 빈 자리에 추가"
            >
              <span>🤖</span>
              AI 추가
            </button>
          )}
          {isHost && (
            <button
              type="button"
              onClick={handleStart}
              disabled={!allReady || pending}
              className="rounded-md bg-cyan-500 px-5 py-2 text-sm font-semibold text-black transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-500"
              title={allReady ? "" : "모든 참가자가 준비해야 시작할 수 있습니다"}
            >
              게임 시작
            </button>
          )}
        </div>
      </div>

      {isHost && !allReady && (
        <p className="mt-3 text-right text-xs text-zinc-500">
          최소 2명 이상, 전원 준비 완료 상태에서 게임을 시작할 수 있습니다.
        </p>
      )}

      {error && (
        <div className="mt-4 flex items-start justify-between gap-3 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs text-red-200 hover:text-red-100"
          >
            닫기
          </button>
        </div>
      )}
    </div>
  );
}
