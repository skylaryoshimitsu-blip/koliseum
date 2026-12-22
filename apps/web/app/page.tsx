import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadHome } from "@/lib/data.ts";
import { Home } from "@/components/home.tsx";

export default async function HomePage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const data = await loadHome();

  return (
    <Home data={data} now={new Date().toISOString()} email={session.email} />
  );
}
