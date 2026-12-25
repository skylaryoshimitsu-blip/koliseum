import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadHome } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Home } from "@/components/home.tsx";

export default async function HomePage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const data = await loadHome();
  const now = new Date();

  return (
    <Shell
      projects={shellProjects(data.projects)}
      engine={engineStatus(data.connections, data.syncStates, now)}
    >
      <Home data={data} now={now.toISOString()} email={session.email} signedInAt={session.signedInAt} />
    </Shell>
  );
}
