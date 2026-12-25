import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadAlerts, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Panel } from "@/components/bits.tsx";
import { Pages } from "@/components/full-list.tsx";
import { AlertList } from "@/components/alerts.tsx";

export const metadata = { title: "Alerts · Koliseum" };

export default async function AlertsPage({ searchParams }: PageProps<"/alerts">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { page } = await searchParams;
  const now = new Date();
  const [list, shell] = await Promise.all([loadAlerts(Number.parseInt(String(page), 10) || 1), loadShell()]);

  return (
    <Shell projects={shellProjects(shell.projects)} engine={engineStatus(shell.connections, shell.syncStates, now)}>
      <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
        <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Alerts</h1>
        <Panel title={`${list.total} in all, newest first`}>
          <AlertList alerts={list.rows} now={now} />
          <Pages path="/alerts" filter={{}} page={list.page} pages={list.pages} />
        </Panel>
      </div>
    </Shell>
  );
}
