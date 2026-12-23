import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { ImportChats } from "@/components/import-chats.tsx";

export default async function ImportPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const shell = await loadShell();
  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, new Date())}
    >
      <ImportChats />
    </Shell>
  );
}
