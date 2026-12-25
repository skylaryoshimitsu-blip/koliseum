import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { rowId, loadRuns, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import type { RunKind } from "@/lib/shapes.ts";
import { Panel, RunList } from "@/components/bits.tsx";
import { Pages, ProjectFilter } from "@/components/full-list.tsx";
import { listHref } from "@/lib/list-href.ts";
import Link from "next/link";

export const metadata = { title: "Agent runs · Koliseum" };

const KINDS: [RunKind | null, string][] = [[null, "All"], ["agent_session", "Agents"], ["automation", "Automations"]];

export default async function RunsPage({ searchParams }: PageProps<"/runs">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { project, kind: asked, page, open } = await searchParams;
  const kind = KINDS.find(([k]) => k !== null && k === asked)?.[0] ?? null;
  const now = new Date();
  const [list, shell] = await Promise.all([
    loadRuns(typeof project === "string" ? project : null, kind, Number.parseInt(String(page), 10) || 1, rowId(open)), loadShell(),
  ]);
  const filter = { project: list.project?.id ?? null, kind };

  return (
    <Shell projects={shellProjects(shell.projects)} engine={engineStatus(shell.connections, shell.syncStates, now)}>
      <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Agent runs</h1>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto">
            <nav aria-label="Kind" className="flex gap-1 rounded-[10px] border border-line p-1">
              {KINDS.map(([k, label]) => (
                <Link
                  key={label} href={listHref("/runs", { ...filter, kind: k })} aria-current={k === kind ? "page" : undefined}
                  className={`rounded-[7px] px-3 py-1.5 text-[12px] ${k === kind ? "bg-card-raised font-semibold text-ink" : "text-muted"}`}
                >
                  {label}
                </Link>
              ))}
            </nav>
            <ProjectFilter path="/runs" filter={filter} projects={list.projects} />
          </div>
        </header>
        <Panel title={`${list.total} in all, newest first`}>
          <RunList runs={list.rows} automationNames={list.automationNames} now={now} showProject={!list.project} />
          <Pages path="/runs" filter={filter} page={list.page} pages={list.pages} />
        </Panel>
      </div>
    </Shell>
  );
}
