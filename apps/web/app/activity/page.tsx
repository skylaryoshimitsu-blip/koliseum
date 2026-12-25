import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadActivity, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { EventList, Panel } from "@/components/bits.tsx";
import { Pages, ProjectFilter } from "@/components/full-list.tsx";

export const metadata = { title: "Live activity · Koliseum" };

export default async function ActivityPage({ searchParams }: PageProps<"/activity">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { project, page } = await searchParams;
  const now = new Date();
  const [list, shell] = await Promise.all([
    loadActivity(typeof project === "string" ? project : null, Number.parseInt(String(page), 10) || 1), loadShell(),
  ]);
  const filter = { project: list.project?.id ?? null };

  return (
    <Shell projects={shellProjects(shell.projects)} engine={engineStatus(shell.connections, shell.syncStates, now)}>
      <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Live activity</h1>
          <div className="min-w-0 sm:ml-auto"><ProjectFilter path="/activity" filter={filter} projects={list.projects} /></div>
        </header>
        <Panel title={`${list.total} in all, newest first`}>
          <EventList events={list.rows} now={now} />
          <Pages path="/activity" filter={filter} page={list.page} pages={list.pages} />
        </Panel>
      </div>
    </Shell>
  );
}
