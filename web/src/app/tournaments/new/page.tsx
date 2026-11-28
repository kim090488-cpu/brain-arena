import { NewTournamentForm } from "./NewTournamentForm";
import { connection } from "next/server";
import { AppHeader } from "@/components/AppHeader";
import { getCurrentUser } from "@/lib/supabase/user";
import { redirect } from "next/navigation";

export const instant = false;

type SearchParams = Promise<{ error?: string }>;

export default async function NewTournamentPage(props: { searchParams: SearchParams }) {
  await connection();
  const current = await getCurrentUser();
  if (!current) redirect("/auth/login");
  const { error } = await props.searchParams;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader profile={current.profile} email={current.user.email} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-8">
        <NewTournamentForm initialError={error} />
      </main>
    </div>
  );
}
