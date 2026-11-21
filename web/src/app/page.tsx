import Link from "next/link";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";

// 쿠키 기반 로그인 상태에 따라 UI가 바뀌므로 동적 렌더.
export const instant = false;

export default async function Home() {
  const current = await getCurrentUser();
  const isAuthed = !!current;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current?.profile} email={current?.user.email} />

      <main className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <p className="mb-3 text-xs uppercase tracking-[0.4em] text-cyan-400/80 sm:text-sm">
          Inference Stock Game
        </p>
        <h1 className="mb-5 max-w-3xl text-3xl font-bold leading-tight text-zinc-50 sm:text-4xl md:text-5xl">
          숨겨진 규칙을 추리하고
          <br />
          <span className="text-cyan-300">가장 많이 번 사람</span>이 이긴다.
        </h1>
        <p className="mb-10 max-w-xl text-sm text-zinc-400 sm:text-base">
          8개 주식 A~H. 매 게임 서버가 16개 규칙을 숨겨두고, 매 라운드마다 힌트가
          하나씩 공개됩니다. 2~10명이 20라운드 동안 거래하며 규칙을 추론하는
          실시간 추론형 주식 게임.
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3">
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
          <Link
            href="/ranking"
            className="rounded-full border border-white/15 px-6 py-3 font-medium text-zinc-200 transition hover:bg-white/5"
          >
            랭킹 보기
          </Link>
        </div>

        {/* 핵심 포인트 3블록 */}
        <div className="mt-16 grid w-full max-w-4xl gap-4 sm:grid-cols-3">
          <FeatureCard
            label="숨겨진 규칙"
            title="16개 규칙 추론"
            text="서버가 매 게임마다 조건을 섞어 생성. 라운드마다 힌트가 하나씩 드러납니다."
          />
          <FeatureCard
            label="실시간 거래"
            title="2분 × 20라운드"
            text="2~10명이 동시에 매수/매도. 거래 데이터 자체가 다른 종목의 규칙에 영향."
          />
          <FeatureCard
            label="종합 랭킹"
            title="누적 포인트"
            text="게임마다 등수에 따라 포인트가 쌓입니다. 플랫폼 전체 랭킹에 반영."
          />
        </div>

        <p className="mt-16 text-xs text-zinc-500">
          기획서: <code className="text-zinc-400">docs/02_주식게임_기획서.md</code>
        </p>
      </main>
    </div>
  );
}

function FeatureCard({
  label,
  title,
  text,
}: {
  label: string;
  title: string;
  text: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-5 text-left">
      <div className="text-xs uppercase tracking-widest text-cyan-400">{label}</div>
      <div className="mt-1 text-lg font-semibold text-zinc-100">{title}</div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{text}</p>
    </div>
  );
}
