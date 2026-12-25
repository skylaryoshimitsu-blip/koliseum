import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadProject, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { HealthDot, Panel, PROVIDER_LABEL, sinceWords } from "@/components/bits.tsx";
import { ActivityCard, RunsCard } from "@/components/feeds.tsx";
import { ProjectControls } from "@/components/project-controls.tsx";
import type { RunView } from "@koliseum/core";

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
        <Link href="/projects" className="text-[13px]">← Projects</Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">{project.name}</h1>
          <HealthDot health={project.health} />
          {project.kind === "client" && project.clientName ? (
            <span className="rounded-[6px] border border-line px-2 py-0.5 text-[12px] text-muted">
              {project.clientName}
            </span>
          ) : null}
          {project.hidden ? <span className="rounded-[6px] border border-line px-2 py-0.5 text-[12px] text-muted">Hidden</span> : null}
          <div className="sm:ml-auto"><ProjectControls id={project.id} name={project.name} hidden={project.hidden ?? false} leave /></div>
        </div>
        {project.healthReason ? (
          <p className="mt-1.5 mb-0 text-[13px] text-muted">{project.healthReason}</p>
        ) : null}
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[1fr_2fr]">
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

        <ActivityCard events={events} project={project.id} now={now.toISOString()} />
      </div>

      <RunsCard runs={runViews} project={project.id} now={now.toISOString()} />
    </div>
    </Shell>
  );
}
