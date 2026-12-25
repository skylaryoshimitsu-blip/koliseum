import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadSettings, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Settings } from "@/components/settings.tsx";

export const metadata = { title: "Settings · Koliseum" };

export default async function SettingsPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const now = new Date();
  const [data, shell] = await Promise.all([loadSettings(), loadShell()]);

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <Settings data={data} connections={shell.connections} authenticators={session.authenticators} now={now.toISOString()} />
    </Shell>
  );
}
