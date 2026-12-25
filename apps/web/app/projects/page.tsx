import { redirect } from "next/navigation";
import { projectCards } from "@koliseum/core";
import { readSession } from "@/lib/supabase/server.ts";
import { loadProjects, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Projects } from "@/components/projects.tsx";

export const metadata = { title: "Projects · Koliseum" };

export default async function ProjectsPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const now = new Date();
  const [{ resources, events }, shell] = await Promise.all([loadProjects(), loadShell()]);

  return (
    <Shell projects={shellProjects(shell.projects)} engine={engineStatus(shell.connections, shell.syncStates, now)}>
      <Projects cards={projectCards(shell.projects, resources, events, now)} now={now.toISOString()} />
    </Shell>
  );
}
