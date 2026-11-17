import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  // (app) 그룹은 전부 로그인 쿠키 기반이라 동적 렌더로 강제.
  await connection();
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
