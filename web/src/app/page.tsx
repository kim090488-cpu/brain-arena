import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "./auth/actions";

export const instant = false;

const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "Brain Arena";

export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let username: string | null = null;
  if (user) {
    const { data } = await supabase
      .from("profiles")
      .select("username")
      .eq("id", user.id)
      .maybeSingle();
    username = data?.username ?? null;
  }

  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center justify-between px-6 py-4">
        <div className="text-lg font-semibold tracking-wide text-zinc-50">
          <span className="text-cyan-400">{APP_NAME.split(" ")[0]}</span>
          {APP_NAME.includes(" ") && (
            <span className="ml-1 text-zinc-200">{APP_NAME.split(" ").slice(1).join(" ")}</span>
          )}
        </div>

        <nav className="flex items-center gap-3 text-sm">
          {user ? (
            <>
              <span className="text-zinc-300">
                {username ?? user.email}
              </span>
              <form action={signOut}>
                <button
                  type="submit"
                  className="rounded-md border border-white/10 px-3 py-1.5 text-zinc-200 transition hover:bg-white/5"
                >
                  로그아웃
                </button>
              </form>
            </>
          ) : (
            <>
              <Link
                href="/auth/login"
                className="rounded-md border border-white/10 px-3 py-1.5 text-zinc-200 transition hover:bg-white/5"
              >
                로그인
              </Link>
              <Link
                href="/auth/signup"
                className="rounded-md bg-cyan-500 px-3 py-1.5 font-medium text-black transition hover:bg-cyan-400"
              >
                회원가입
              </Link>
            </>
          )}
        </nav>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <p className="mb-3 text-sm uppercase tracking-[0.4em] text-cyan-400/80">
          Realtime Brain Battle
        </p>
        <h1 className="mb-5 max-w-2xl text-4xl font-bold leading-tight text-zinc-50 md:text-5xl">
          두뇌로 겨뤄라.
          <br />
          <span className="text-cyan-300">한 판 15분</span>, 매 턴이 승부.
        </h1>
        <p className="mb-10 max-w-xl text-base text-zinc-400">
          숫자 추리 · 기억력 · 암산 · 패턴 · 논리. 보드 위에서 2~6명이 실시간으로 미션을 겨루는
          온라인 두뇌 서바이벌 보드게임.
        </p>

        <div className="flex gap-3">
          {user ? (
            <Link
              href="/lobby"
              className="rounded-full bg-cyan-500 px-6 py-3 font-semibold text-black transition hover:bg-cyan-400"
            >
              로비로 이동
            </Link>
          ) : (
            <Link
              href="/auth/signup"
              className="rounded-full bg-cyan-500 px-6 py-3 font-semibold text-black transition hover:bg-cyan-400"
            >
              지금 시작하기
            </Link>
          )}
          <a
            href="#"
            className="rounded-full border border-white/15 px-6 py-3 font-medium text-zinc-200 transition hover:bg-white/5"
          >
            어떻게 플레이하나요?
          </a>
        </div>

        <p className="mt-16 text-xs text-zinc-500">
          Phase 1 (프로젝트 셋업) · 기획서: <code className="text-zinc-400">docs/01_게임기획서.md</code>
        </p>
      </main>
    </div>
  );
}
