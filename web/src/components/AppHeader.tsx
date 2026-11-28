import Link from "next/link";
import { signOut } from "@/app/auth/actions";
import type { Profile } from "@/lib/supabase/user";

const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "배틀 주식게임";

type Props = {
  profile?: Profile | null;
  email?: string | null;
};

export function AppHeader({ profile, email }: Props) {
  const isAuthed = !!profile || !!email;
  const brand = APP_NAME.split(" ");

  return (
    <header className="flex items-center justify-between border-b border-white/5 px-6 py-4">
      <Link href="/" className="text-lg font-semibold tracking-wide text-zinc-50">
        <span className="text-cyan-400">{brand[0]}</span>
        {brand.length > 1 && (
          <span className="ml-1 text-zinc-200">{brand.slice(1).join(" ")}</span>
        )}
      </Link>

      <nav className="flex items-center gap-2 text-sm sm:gap-3">
        <Link
          href="/ranking"
          className="rounded-md px-2 py-1.5 text-zinc-300 transition hover:bg-white/5 sm:px-3"
        >
          랭킹
        </Link>
        {isAuthed ? (
          <>
            <Link
              href="/lobby"
              className="rounded-md px-2 py-1.5 text-zinc-300 transition hover:bg-white/5 sm:px-3"
            >
              로비
            </Link>
            <Link
              href="/tournaments"
              className="rounded-md px-2 py-1.5 text-zinc-300 transition hover:bg-white/5 sm:px-3"
            >
              대회
            </Link>
            <Link
              href="/history"
              className="rounded-md px-2 py-1.5 text-zinc-300 transition hover:bg-white/5 sm:px-3"
            >
              전적
            </Link>
            <span className="hidden rounded-md bg-white/5 px-3 py-1.5 text-zinc-200 sm:inline">
              {profile?.username ?? email}
            </span>
            <form action={signOut}>
              <button
                type="submit"
                className="rounded-md border border-white/10 px-2 py-1.5 text-zinc-200 transition hover:bg-white/5 sm:px-3"
              >
                로그아웃
              </button>
            </form>
          </>
        ) : (
          <>
            <Link
              href="/auth/login"
              className="rounded-md border border-white/10 px-2 py-1.5 text-zinc-200 transition hover:bg-white/5 sm:px-3"
            >
              로그인
            </Link>
            <Link
              href="/auth/signup"
              className="rounded-md bg-cyan-500 px-2 py-1.5 font-medium text-black transition hover:bg-cyan-400 sm:px-3"
            >
              회원가입
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
