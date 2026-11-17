import Link from "next/link";
import { signOut } from "@/app/auth/actions";
import type { Profile } from "@/lib/supabase/user";

const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "Brain Arena";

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

      <nav className="flex items-center gap-3 text-sm">
        {isAuthed ? (
          <>
            <Link
              href="/lobby"
              className="rounded-md px-3 py-1.5 text-zinc-300 transition hover:bg-white/5"
            >
              로비
            </Link>
            <span className="rounded-md bg-white/5 px-3 py-1.5 text-zinc-200">
              {profile?.username ?? email}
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
  );
}
