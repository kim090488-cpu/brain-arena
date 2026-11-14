import Link from "next/link";
import { signIn } from "../actions";

export const instant = false;

type SearchParams = Promise<{ error?: string }>;

export default async function LoginPage(props: { searchParams: SearchParams }) {
  const { error } = await props.searchParams;

  return (
    <div className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900/60 p-8 backdrop-blur">
        <h1 className="mb-1 text-2xl font-semibold text-zinc-50">로그인</h1>
        <p className="mb-6 text-sm text-zinc-400">Brain Arena 에 들어오세요</p>

        <form action={signIn} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            이메일
            <input
              type="email"
              name="email"
              required
              autoComplete="email"
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            비밀번호
            <input
              type="password"
              name="password"
              required
              autoComplete="current-password"
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            />
          </label>

          {error && (
            <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>
          )}

          <button
            type="submit"
            className="mt-2 rounded-md bg-cyan-500 py-2 font-semibold text-black transition hover:bg-cyan-400"
          >
            로그인
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-zinc-400">
          계정이 없으신가요?{" "}
          <Link href="/auth/signup" className="text-cyan-400 hover:underline">
            회원가입
          </Link>
        </p>
      </div>
    </div>
  );
}
