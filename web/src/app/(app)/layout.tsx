import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/supabase/user";
import { AppHeader } from "@/components/AppHeader";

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
