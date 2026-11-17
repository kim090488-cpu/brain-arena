import Link from "next/link";
import { createRoom } from "../actions";

export const instant = false;

type SearchParams = Promise<{ error?: string }>;

export default async function NewRoomPage(props: { searchParams: SearchParams }) {
  const { error } = await props.searchParams;

  return (
    <div className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900/60 p-8 backdrop-blur">
        <h1 className="mb-1 text-2xl font-semibold text-zinc-50">새 방 만들기</h1>
        <p className="mb-6 text-sm text-zinc-400">
          만들자마자 방장으로 자동 참가됩니다. 초대 코드로 친구를 부르세요.
        </p>

        <form action={createRoom} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            방 이름
            <input
              type="text"
              name="name"
              required
              maxLength={40}
              placeholder="예: 두뇌 대결 1판"
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            최대 인원
            <select
              name="maxPlayers"
              defaultValue={6}
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            >
              {[2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}명
                </option>
              ))}
            </select>
            <span className="text-xs text-zinc-500">MVP에서는 최대 6명까지 지원합니다.</span>
          </label>

          {error && (
            <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>
          )}

          <div className="mt-2 flex gap-2">
            <Link
              href="/lobby"
              className="flex-1 rounded-md border border-white/10 py-2 text-center text-zinc-200 transition hover:bg-white/5"
            >
              취소
            </Link>
            <button
              type="submit"
              className="flex-1 rounded-md bg-cyan-500 py-2 font-semibold text-black transition hover:bg-cyan-400"
            >
              방 만들기
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
