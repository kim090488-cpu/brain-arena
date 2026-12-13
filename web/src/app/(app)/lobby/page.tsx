import Link from "next/link";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { joinByCode } from "../rooms/actions";
import { QuickMatchButton } from "./QuickMatchButton";
import { GameFilterTabs, type GameFilter } from "./GameFilterTabs";

export const instant = false;

type SearchParams = Promise<{ error?: string; game?: string }>;

type RoomRow = {
  id: string;
  code: string;
  name: string;
  max_players: number;
  created_at: string;
  host_id: string;
  game_type: string;
  host: { username: string } | null;
  members: { user_id: string }[];
};

type QuickMatchable =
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

const GAME_LABEL: Record<string, { label: string; cls: string }> = {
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

const VALID_FILTERS: ReadonlySet<string> = new Set([
  "all",
  "baffle_v1",
  "wallgo_v1",
  "sniper_v1",
  "russian_v1",
  "cubecount_v1",
  "pixel_v1",
  "blackwhite_v1",
  "archery_v1",
  "point_omok_v1",
  "unknown_v1",
  "tower_equation_v1",
]);

export default async function LobbyPage(props: { searchParams: SearchParams }) {
  await connection();
  const { error, game } = await props.searchParams;
  const filter: GameFilter = (game && VALID_FILTERS.has(game) ? game : "all") as GameFilter;
  const supabase = await createClient();

  let query = supabase
    .from("rooms")
    .select(
      `id, code, name, max_players, created_at, host_id, game_type,
       host:profiles!rooms_host_id_fkey(username),
       members:room_players(user_id)`,
    )
    .eq("status", "waiting")
    .order("created_at", { ascending: false })
    .limit(50);
  if (filter !== "all") {
    query = query.eq("game_type", filter);
  }
  const { data: rawRooms } = await query;
  // 방장(host_id)이 room_players 에 없는 방은 "좀비 방" → 목록에서 제외.
  const rooms = ((rawRooms as unknown as RoomRow[] | null) ?? []).filter((r) =>
    r.members.some((m) => m.user_id === r.host_id),
  );

  const filterLabel = filter !== "all" ? GAME_LABEL[filter]?.label ?? filter : null;

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
      <div className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-50">로비</h1>
          <p className="text-sm text-zinc-400">
            {filterLabel ? (
              <>
                <span className="text-zinc-200">{filterLabel}</span> 방 {rooms.length}개
              </>
            ) : (
              <>열려있는 방 {rooms.length}개 · 원하는 방에 입장하거나 새로 만드세요.</>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filter !== "all" && (
            <QuickMatchButton
              gameType={filter as QuickMatchable}
              label={filterLabel ?? filter}
            />
          )}
          <Link
            href={filter === "all" ? "/lobby" : `/lobby?game=${filter}`}
            className="rounded-md border border-white/10 px-3 py-2 text-sm text-zinc-200 transition hover:bg-white/5"
          >
            새로고침
          </Link>
          <Link
            href="/rooms/new"
            className="rounded-md bg-cyan-500 px-4 py-2 text-sm font-semibold text-black transition hover:bg-cyan-400"
          >
            + 방 만들기
          </Link>
        </div>
      </div>

      {/* 게임 필터 탭 */}
      <GameFilterTabs current={filter} />

      {filter === "all" && (
        <p className="mb-4 text-xs text-zinc-500">
          게임을 선택하면 해당 게임의 방만 보이고 <span className="text-zinc-300">빠른 매칭</span> 버튼이 활성화됩니다.
        </p>
      )}

      {/* 초대 코드 입장 */}
      <form
        action={joinByCode}
        className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-zinc-900/40 p-4"
      >
        <label className="text-sm text-zinc-300">초대 코드로 입장:</label>
        <input
          type="text"
          name="code"
          placeholder="ABC123"
          maxLength={6}
          pattern="[A-Fa-f0-9]{6}"
          className="w-28 rounded-md border border-white/10 bg-black/40 px-3 py-1.5 font-mono text-center text-sm uppercase tracking-widest text-zinc-50 outline-none focus:border-cyan-400"
        />
        <button
          type="submit"
          className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-zinc-100 transition hover:bg-white/20"
        >
          입장
        </button>
        {error && (
          <span className="ml-2 rounded-md bg-red-500/10 px-3 py-1 text-xs text-red-300">
            {error}
          </span>
        )}
      </form>

      {/* 방 목록 */}
      {rooms.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 py-16 text-center">
          <p className="text-zinc-400">
            {filterLabel ? `열린 ${filterLabel} 방이 없습니다.` : "열린 방이 없습니다."}
          </p>
          <p className="mt-1 text-sm text-zinc-500">
            {filter !== "all" ? (
              <>위의 <span className="text-zinc-300">빠른 매칭</span> 버튼으로 바로 상대를 찾거나 → </>
            ) : (
              <>첫 방을 만들어 보세요 → </>
            )}
            <Link href="/rooms/new" className="text-cyan-400 hover:underline">
              방 만들기
            </Link>
          </p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rooms.map((room) => {
            const current = room.members?.length ?? 0;
            const full = current >= room.max_players;
            const game = GAME_LABEL[room.game_type] ?? {
              label: room.game_type,
              cls: "bg-white/5 text-zinc-300 border-white/10",
            };
            return (
              <li
                key={room.id}
                className="group rounded-xl border border-white/10 bg-zinc-900/40 p-4 transition hover:border-cyan-400/50"
              >
                <Link href={`/rooms/${room.id}`} className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="line-clamp-1 text-base font-semibold text-zinc-50">
                      {room.name}
                    </h3>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                        full
                          ? "bg-red-500/20 text-red-300"
                          : "bg-cyan-500/20 text-cyan-300"
                      }`}
                    >
                      {current} / {room.max_players}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${game.cls}`}
                    >
                      {game.label}
                    </span>
                    <span className="font-mono tracking-wider text-zinc-500">{room.code}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>방장: {room.host?.username ?? "—"}</span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
