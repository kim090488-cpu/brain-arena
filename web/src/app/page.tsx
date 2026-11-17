import Link from "next/link";
import { connection } from "next/server";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";

export default async function Home() {
  // 쿠키 기반 로그인 상태에 따라 UI가 바뀌므로 동적 렌더 강제.
  await connection();
  const current = await getCurrentUser();
  const isAuthed = !!current;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current?.profile} email={current?.user.email} />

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
          {isAuthed ? (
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
          Phase 2 (로비 & 방 시스템) 개발 중 · 기획서:{" "}
          <code className="text-zinc-400">docs/01_게임기획서.md</code>
        </p>
      </main>
    </div>
  );
}
