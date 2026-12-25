import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadAutomations, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Automations } from "@/components/automations.tsx";

export const metadata = { title: "Automations · Koliseum" };

export default async function AutomationsPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const now = new Date();
  const [data, shell] = await Promise.all([loadAutomations(now), loadShell()]);

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <Automations data={data} now={now.toISOString()} />
    </Shell>
  );
}
