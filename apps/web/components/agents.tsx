"use client";

/** The Agents screen: a standing job for each agent, which Run now gives to a Claude Code session. */

import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AgentsData, AgentView } from "@/lib/shapes.ts";
import { runAgent, saveAgent, setAgentPaused, type ActionResult } from "@/app/actions.ts";
import { isBusy, progressOf, startEffect, TaskAgent, useAgentRecheck, useSlowStart } from "./agent-work.tsx";
import { ClaudeAgents } from "./claude-agents.tsx";
import { AgentSetups, STANDARD } from "./agent-setups.tsx";
import { FIELD, Panel, QUIET, sinceWords, SOLID } from "./bits.tsx";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourWords = (hour: number) => `${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}`;
const NEXT = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric" });

function scheduleWords({ schedule_day: day, schedule_hour: hour, next_run_at: next, paused }: AgentView): string {
  if (hour === null) return "Runs only when you press Run now";
  return `Every ${day === null ? "day" : DAYS[day]} at ${hourWords(hour)}, Manila time` +
    (paused || !next ? "" : `. Next: ${NEXT.format(new Date(next))}`);
}

/** A job to start from. */
const MAINTENANCE = `Find the most useful small fix this project needs, and make it.

Look at its open database warnings, failed deploys and checks, slow or failing tests, and known bugs. Pick the one that matters most and is safe to fix on its own.

In the pull request, say what was wrong, what you changed and how you checked it. A database fix goes in as a migration file: don't apply it, and say that it still has to be applied.`;

export function Agents({ data, now }: { data: AgentsData; now: string }) {
  const { agents, projects, setups } = data;
  const [adding, setAdding] = useState(false);
  useAgentRecheck(agents.map((a) => a.last && progressOf(a.last)));

  return (
    <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Agents</h1>
          <p className="mt-1 mb-0 text-[13px] text-muted">{data.claude.length ? "Each has one job. Agents run by Koliseum start only with your tap; the ones in Claude start by themselves." : "Each has one job, run by you or on a schedule. Nothing starts without your tap."}</p>
        </div>
        {adding ? null : <button type="button" onClick={() => setAdding(true)} className={`${SOLID} sm:ml-auto`}>New agent</button>}
      </header>
      {adding ? (
        <Panel title="New agent"><AgentForm agent={null} projects={projects} setups={setups} onClose={() => setAdding(false)} /></Panel>
      ) : null}
      {data.claude.length ? (
        <>
          <ClaudeAgents agents={data.claude} at={new Date(now)} />
          <h2 className="mt-1 mb-0 text-[13px] font-semibold text-muted">Run by Koliseum</h2>
        </>
      ) : null}
      {agents.length === 0 && !adding ? <p className="m-0 text-[13px] text-muted">No agents yet.</p> : null}
      {agents.map((a) => <Agent key={a.id} agent={a} projects={projects} setups={setups} at={new Date(now)} />)}
      <AgentSetups data={data} />
    </div>
  );
}

function Agent({ agent, projects, setups, at }: { agent: AgentView; projects: AgentsData["projects"]; setups: AgentsData["setups"]; at: Date }) {
  const router = useRouter();
  const [step, setStep] = useState<"look" | "edit" | "confirm">("look");
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slow = useSlowStart();
  const repo = projects.find((p) => p.id === agent.project_id)?.repo;
  const working = agent.last !== null && isBusy(agent.last);
  const act = (doIt: () => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await doIt().catch((): ActionResult => ({ ok: false }));
      if (!slow.is(result) && !result.ok) setError(result.error ?? "That did not go through. Try again.");
      setStep("look");
      router.refresh();
    });
  };

  if (step === "edit") {
    return <Panel title={`Edit ${agent.name}`}><AgentForm agent={agent} projects={projects} setups={setups} onClose={() => setStep("look")} /></Panel>;
  }
  return (
    <Panel title={agent.name} action={agent.paused ? <span className="text-[12px] text-warn">Paused</span> : null}>
      <p className="m-0 text-[12px] text-faint">{agent.project} · {scheduleWords(agent)}{agent.setup ? ` · Runs with ${agent.setup}` : ""}</p>
      <p className="mt-2 mb-0 line-clamp-3 text-[13px] text-muted [overflow-wrap:anywhere]">{agent.job}</p>
      {agent.last ? (
        <div className="mt-3 border-t border-line pt-3">
          <p className="mt-0 mb-1.5 text-[12px] text-faint">Last job · {sinceWords(agent.last.changed_at, at)}</p>
          <TaskAgent task={agent.last} />
        </div>
      ) : null}
      {agent.waiting_approval_id ? (
        <p className="mt-3 mb-0 text-[13px]">Its next job is waiting for you. <Link href="/#waiting" className="font-semibold">Decide on Home</Link></p>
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
          {agent.paused || working || slow.waiting || !repo || agent.waiting_approval_id ? null
            : <button type="button" disabled={busy} onClick={() => { setError(null); setStep("confirm"); }} className={SOLID}>Run now</button>}
          <button type="button" disabled={busy} onClick={() => { setError(null); setStep("edit"); }} className={QUIET}>Edit</button>
          <button type="button" disabled={busy} onClick={() => act(() => setAgentPaused(agent.id, !agent.paused))} className={QUIET}>
            {agent.paused ? "Resume" : "Pause"}
          </button>
        </div>
      )}
      {slow.note && !working ? <p className="mt-2 mb-0">{slow.note}</p> : null}
      {repo ? null : <p className="mt-2 mb-0 text-[12px] text-muted">Agents can no longer work on this project. Edit it to pick another.</p>}
      {error ? <p role="alert" className="mt-2 mb-0 text-[13px] text-bad">{error}</p> : null}
    </Panel>
  );
}

function AgentForm({ agent, projects, setups, onClose }: { agent: AgentView | null; projects: AgentsData["projects"]; setups: AgentsData["setups"]; onClose: () => void }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState(agent?.name ?? "");
  const [project, setProject] = useState(projects.some((p) => p.id === agent?.project_id) ? agent!.project_id : "");
  const [job, setJob] = useState(agent?.job ?? "");
  const [every, setEvery] = useState<"never" | "week" | "day">(
    agent === null || agent.schedule_hour === null ? "never" : agent.schedule_day === null ? "day" : "week",
  );
  const [day, setDay] = useState(agent?.schedule_day ?? 1);
  const [hour, setHour] = useState(agent?.schedule_hour ?? 9);
  const [setup, setSetup] = useState(agent?.setup_id ?? "");
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const result = await saveAgent(
            agent?.id ?? null, name, job, project, every === "week" ? day : null, every === "never" ? null : hour, setup || null,
          ).catch(() => ({ ok: false, error: undefined }));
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
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          When it is due
          <select value={every} onChange={(e) => setEvery(e.target.value as typeof every)} className={FIELD}>
            <option value="never">Only when I press Run now</option>
            <option value="week">Every week</option>
            <option value="day">Every day</option>
          </select>
        </label>
        {every === "week" ? (
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            Day
            <select value={day} onChange={(e) => setDay(Number(e.target.value))} className={FIELD}>
              {DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}
            </select>
          </label>
        ) : null}
        {every === "never" ? null : (
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            Time, Manila
            <select value={hour} onChange={(e) => setHour(Number(e.target.value))} className={FIELD}>
              {Array.from({ length: 24 }, (_, n) => <option key={n} value={n}>{hourWords(n)}</option>)}
            </select>
          </label>
        )}
      </div>
      {setups.length ? (
        <label className="flex flex-col gap-1 self-start text-[12px] text-muted">
          Runs with
          <select value={setup} onChange={(e) => setSetup(e.target.value)} className={FIELD}>
            <option value="">{STANDARD}</option>
            {setups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      ) : null}
      {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={SOLID}>{busy ? "Saving…" : agent ? "Save" : "Create agent"}</button>
        <button type="button" disabled={busy} onClick={onClose} className={QUIET}>Cancel</button>
      </div>
    </form>
  );
}
