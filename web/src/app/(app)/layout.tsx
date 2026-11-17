import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";

// (app) 그룹 전체가 쿠키 기반 인증이라 PPR 프리렌더 불가.
// Next.js 16: instant=false → 블로킹 라우트로 처리.
export const instant = false;

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const current = await getCurrentUser();
  if (!current) {
    redirect("/auth/login");
  }

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current.profile} email={current.user.email} />
      <main className="flex flex-1 flex-col">{children}</main>
    </div>
  );
}
