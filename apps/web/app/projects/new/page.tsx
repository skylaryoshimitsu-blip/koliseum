import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadShell, loadUnfinishedProject } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { NewProject } from "@/components/new-project.tsx";

export default async function NewProjectPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const [unfinished, shell] = await Promise.all([loadUnfinishedProject(), loadShell()]);
  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, new Date())}
    >
      <NewProject unfinished={unfinished} />
    </Shell>
  );
}
