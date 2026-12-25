import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { rowId, loadLog, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Panel } from "@/components/bits.tsx";
import { Pages, ProjectFilter } from "@/components/full-list.tsx";
import { NoticeList } from "@/components/notices.tsx";

export const metadata = { title: "Log · Koliseum" };

export default async function LogPage({ searchParams }: PageProps<"/log">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { project, page, open } = await searchParams;
  const now = new Date();
  const [list, shell] = await Promise.all([
    loadLog(typeof project === "string" ? project : null, Number.parseInt(String(page), 10) || 1, rowId(open)), loadShell(),
  ]);
  const filter = { project: list.project?.id ?? null };

  return (
    <Shell projects={shellProjects(shell.projects)} engine={engineStatus(shell.connections, shell.syncStates, now)}>
      <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Log</h1>
          <div className="min-w-0 sm:ml-auto"><ProjectFilter path="/log" filter={filter} projects={list.projects} /></div>
        </header>
        <Panel title={`${list.total} in all, newest first`}>
          <NoticeList notices={list.rows} now={now} />
          <Pages path="/log" filter={filter} page={list.page} pages={list.pages} />
        </Panel>
      </div>
    </Shell>
  );
}
