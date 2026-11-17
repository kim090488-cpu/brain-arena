import Link from "next/link";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { joinByCode } from "../rooms/actions";

export const instant = false;

type SearchParams = Promise<{ error?: string }>;

type RoomRow = {
  id: string;
  code: string;
  name: string;
  max_players: number;
  created_at: string;
  host_id: string;
  host: { username: string } | null;
  players_count: { count: number }[];
};

export default async function LobbyPage(props: { searchParams: SearchParams }) {
  await connection();
  const { error } = await props.searchParams;
  const supabase = await createClient();

  const { data: rawRooms } = await supabase
    .from("rooms")
    .select(
      `id, code, name, max_players, created_at, host_id,
       host:profiles!rooms_host_id_fkey(username),
       players_count:room_players(count)`,
    )
    .eq("status", "waiting")
    .order("created_at", { ascending: false })
    .limit(50);

  const rooms = (rawRooms as unknown as RoomRow[] | null) ?? [];

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
      <div className="mb-6 flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-50">로비</h1>
          <p className="text-sm text-zinc-400">
            열려있는 방 {rooms.length}개 · 원하는 방에 입장하거나 새로 만드세요.
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/lobby"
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
          <p className="text-zinc-400">열린 방이 없습니다.</p>
          <p className="mt-1 text-sm text-zinc-500">
            첫 방을 만들어 보세요 → <Link href="/rooms/new" className="text-cyan-400 hover:underline">방 만들기</Link>
          </p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rooms.map((room) => {
            const current = room.players_count?.[0]?.count ?? 0;
            const full = current >= room.max_players;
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
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>방장: {room.host?.username ?? "—"}</span>
                    <span className="font-mono tracking-wider text-zinc-500">{room.code}</span>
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
