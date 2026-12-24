"use client";

/** The Agents screen: a standing job for each agent, which Run now gives to a Claude Code session. */

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AgentsData, AgentView } from "@/lib/shapes.ts";
import { runAgent, saveAgent, setAgentPaused, type ActionResult } from "@/app/actions.ts";
import { isBusy, progressOf, startEffect, TaskAgent, useAgentRecheck } from "./agent-work.tsx";
import { Panel, QUIET, sinceWords, SOLID } from "./bits.tsx";

const FIELD = "rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[14px] text-ink";

/** A job to start from. */
const MAINTENANCE = `Find the most useful small fix this project needs, and make it.

Look at its open database warnings, failed deploys and checks, slow or failing tests, and known bugs. Pick the one that matters most and is safe to fix on its own.

In the pull request, say what was wrong, what you changed and how you checked it. A database fix goes in as a migration file: don't apply it, and say that it still has to be applied.`;

export function Agents({ data, now }: { data: AgentsData; now: string }) {
  const { agents, projects } = data;
  const [adding, setAdding] = useState(false);
  useAgentRecheck(agents.map((a) => a.last && progressOf(a.last)));

  return (
    <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Agents</h1>
          <p className="mt-1 mb-0 text-[13px] text-muted">Each has one job it can do again and again. Nothing runs until you press Run now.</p>
        </div>
        {adding ? null : <button type="button" onClick={() => setAdding(true)} className={`${SOLID} sm:ml-auto`}>New agent</button>}
      </header>
      {adding ? (
        <Panel title="New agent"><AgentForm agent={null} projects={projects} onClose={() => setAdding(false)} /></Panel>
      ) : null}
      {agents.length === 0 && !adding ? <p className="m-0 text-[13px] text-muted">No agents yet.</p> : null}
      {agents.map((a) => <Agent key={a.id} agent={a} projects={projects} at={new Date(now)} />)}
    </div>
  );
}

function Agent({ agent, projects, at }: { agent: AgentView; projects: AgentsData["projects"]; at: Date }) {
  const router = useRouter();
  const [step, setStep] = useState<"look" | "edit" | "confirm">("look");
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const repo = projects.find((p) => p.id === agent.project_id)?.repo;
  const working = agent.last !== null && isBusy(agent.last);
  const act = (doIt: () => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await doIt().catch(() => ({ ok: false, error: undefined }));
      if (!result.ok) setError(result.error ?? "That did not go through. Try again.");
      setStep("look");
      router.refresh();
    });
  };

  if (step === "edit") {
    return <Panel title={`Edit ${agent.name}`}><AgentForm agent={agent} projects={projects} onClose={() => setStep("look")} /></Panel>;
  }
  return (
    <Panel title={agent.name} action={agent.paused ? <span className="text-[12px] text-warn">Paused</span> : null}>
      <p className="m-0 text-[12px] text-faint">{agent.project}</p>
      <p className="mt-2 mb-0 line-clamp-3 text-[13px] text-muted [overflow-wrap:anywhere]">{agent.job}</p>
      {agent.last ? (
        <div className="mt-3 border-t border-line pt-3">
          <p className="mt-0 mb-1.5 text-[12px] text-faint">Last job · {sinceWords(agent.last.changed_at, at)}</p>
          <TaskAgent task={agent.last} />
        </div>
      ) : null}
      {step === "confirm" ? (
        <div className="mt-3 flex flex-col gap-2 text-[13px]">
          <p className="m-0">Run {agent.name} now? This {startEffect(repo ?? null, false)}</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => act(() => runAgent(agent.id))} className={SOLID}>{busy ? "Starting…" : "Yes, run it"}</button>
            <button type="button" disabled={busy} onClick={() => setStep("look")} className={QUIET}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {agent.paused || working || !repo ? null
            : <button type="button" disabled={busy} onClick={() => { setError(null); setStep("confirm"); }} className={SOLID}>Run now</button>}
          <button type="button" disabled={busy} onClick={() => { setError(null); setStep("edit"); }} className={QUIET}>Edit</button>
          <button type="button" disabled={busy} onClick={() => act(() => setAgentPaused(agent.id, !agent.paused))} className={QUIET}>
            {agent.paused ? "Resume" : "Pause"}
          </button>
        </div>
      )}
      {repo ? null : <p className="mt-2 mb-0 text-[12px] text-muted">Agents can no longer work on this project. Edit it to pick another.</p>}
      {error ? <p role="alert" className="mt-2 mb-0 text-[13px] text-bad">{error}</p> : null}
    </Panel>
  );
}

function AgentForm({ agent, projects, onClose }: { agent: AgentView | null; projects: AgentsData["projects"]; onClose: () => void }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState(agent?.name ?? "");
  const [project, setProject] = useState(projects.some((p) => p.id === agent?.project_id) ? agent!.project_id : "");
  const [job, setJob] = useState(agent?.job ?? "");
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const result = await saveAgent(agent?.id ?? null, name, job, project).catch(() => ({ ok: false, error: undefined }));
          if (!result.ok) return setError(result.error ?? "That could not be saved. Try again.");
          onClose();
          router.refresh();
        });
      }}
    >
      <label className="flex flex-col gap-1 text-[12px] text-muted">
        Name
        <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-muted">
        Project
        <select required value={project} onChange={(e) => setProject(e.target.value)} className={FIELD}>
          <option value="">Choose one</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="flex flex-col gap-1 text-[12px] text-muted">
        <label htmlFor={id}>Its job, every time it runs</label>
        <textarea id={id} required maxLength={10_000} rows={9} value={job} onChange={(e) => setJob(e.target.value)} className={`${FIELD} resize-y`} />
        {job.trim() ? null : (
          <button type="button" onClick={() => { setJob(MAINTENANCE); if (!name.trim()) setName("Maintenance"); }} className={`${QUIET} mt-1 self-start`}>
            Start from the maintenance job
          </button>
        )}
      </div>
      {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={SOLID}>{busy ? "Saving…" : agent ? "Save" : "Create agent"}</button>
        <button type="button" disabled={busy} onClick={onClose} className={QUIET}>Cancel</button>
      </div>
    </form>
  );
}
