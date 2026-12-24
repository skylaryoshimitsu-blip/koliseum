import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadAgents, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Agents } from "@/components/agents.tsx";

export default async function AgentsPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const now = new Date();
  const [data, shell] = await Promise.all([loadAgents(), loadShell()]);

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <Agents data={data} now={now.toISOString()} />
    </Shell>
  );
}
