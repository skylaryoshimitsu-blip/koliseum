import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadProject, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { FEED_SIZE, RUNS_LIMIT } from "@/lib/shapes.ts";
import {
  HealthDot, Panel, PROVIDER_LABEL, RunList, SeverityDot, clockWords, sinceWords,
} from "@/components/bits.tsx";
import type { RunView } from "@koliseum/core";

const TIME_ZONE = "Asia/Manila";

export default async function ProjectPage({ params }: PageProps<"/projects/[id]">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { id } = await params;
  const [detail, shell] = await Promise.all([loadProject(id), loadShell()]);
  const { project, resources, events, runs } = detail;
  if (!project) notFound();

  const now = new Date();
  // The runs already belong to this project (loadProject matched them by repo),
  // so the project label is left off in the list.
  const runViews: RunView[] = runs.map((run) => ({ run, project }));

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <div className="flex min-h-screen flex-col gap-6 px-5 py-6 sm:px-8 sm:py-7">
      <div>
        <Link href="/" className="text-[13px]">← Home</Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">{project.name}</h1>
          <HealthDot health={project.health} />
          {project.kind === "client" && project.clientName ? (
            <span className="rounded-[6px] border border-line px-2 py-0.5 text-[12px] text-muted">
              {project.clientName}
            </span>
          ) : null}
        </div>
        {project.healthReason ? (
          <p className="mt-1.5 mb-0 text-[13px] text-muted">{project.healthReason}</p>
        ) : null}
      </div>

      <div className="grid gap-5 xl:grid-cols-[1fr_2fr]">
        <Panel title={`Resources · ${resources.length}`}>
          {resources.length === 0 ? (
            <p className="m-0 text-[13px] text-muted">Nothing grouped into this project yet.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {resources.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="text-[11px] text-faint">{PROVIDER_LABEL[r.provider]}</span>
                  {r.url ? (
                    <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>
                  ) : (
                    <span>{r.name}</span>
                  )}
                  <span className="ml-auto text-[11px] text-faint">
                    {r.lastActivityAt ? sinceWords(r.lastActivityAt, now) : "no activity seen"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`Recent activity · last ${FEED_SIZE}`}>
          {events.length === 0 ? (
            <p className="m-0 text-[13px] text-muted">
              No events recorded against this project&rsquo;s resources yet.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {events.map((e) => (
                <li key={e.externalId} className="flex gap-3 border-b border-line py-2.5 last:border-b-0">
                  <span className="w-[52px] flex-none font-mono text-[12px] text-faint">
                    {clockWords(e.occurredAt, TIME_ZONE)}
                  </span>
                  <SeverityDot severity={e.severity} />
                  <span className="min-w-0 text-[13px]">
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a>
                    ) : e.title}
                    <span className="ml-2 text-[11px] text-faint">{sinceWords(e.occurredAt, now)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title={`Agent runs · last ${RUNS_LIMIT}`}>
        <RunList runs={runViews} now={now} showProject={false} />
      </Panel>
    </div>
    </Shell>
  );
}
