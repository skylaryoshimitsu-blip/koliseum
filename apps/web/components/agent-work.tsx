"use client";

/** Starting an agent on an approved spec, and how it is doing. Shared by Home and Chat. */

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import type { AgentProgress, AgentState, RunStatus, TaskAgentRow } from "@koliseum/core";
import { useRefresh, useSteadyRefresh } from "./refresh.tsx";
import { RunStatusDot } from "./bits.tsx";
import { startAgent, stopAgent, type ActionResult } from "@/app/actions.ts";

const PROGRESS: Record<AgentProgress | "stopping", { says: string; dot: RunStatus }> = {
  starting: { says: "Starting…", dot: "running" },
  started: { says: "Started", dot: "running" },
  running: { says: "Working on it", dot: "running" },
  stopping: { says: "Stopping. It finishes the action it is in the middle of first.", dot: "running" },
  succeeded: { says: "Finished", dot: "succeeded" },
  failed: { says: "Could not finish", dot: "failed" },
  cancelled: { says: "Stopped early", dot: "cancelled" },
  stale: { says: "Went quiet. Open the session to see where it stopped.", dot: "stale" },
  quiet: { says: "Started, but not heard from. Open the session to see why.", dot: "stale" },
  refused: { says: "Did not start", dot: "failed" },
  unclear: { says: "It may have started. Look in Claude Code before trying again.", dot: "stale" },
};

const BUSY: (AgentProgress | null)[] = ["starting", "started", "running"];
export const isBusy = (task: TaskAgentRow) => BUSY.includes(task.agent_progress);

/** How the latest agent on a task is doing, or that it was told to stop. */
export const progressOf = (task: TaskAgentRow) =>
  task.stop_requested_at && isBusy(task) ? "stopping" as const : task.agent_progress;

/**
 * An agent that was started: how it is doing, its session and its pull requests.
 * With a task, those are reached through its page, where they can go live.
 */
export function AgentWork({ work, task, progress = work.agent_progress }: {
  work: AgentState; task: string | null; progress?: AgentProgress | "stopping" | null;
}) {
  const { says, dot } = PROGRESS[progress ?? "starting"];
  const session = work.session_url ?? (work.agent_progress === "unclear" ? "https://claude.ai/code" : null);
  return (
    <span role="status" className="flex gap-2 text-[13px]">
      <RunStatusDot status={dot} />
      <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
        <span className="font-semibold text-ink">{says}</span>
        {work.agent_error ? <span className="block text-bad">{work.agent_error}</span> : null}
        {work.run_summary ? <span className="block whitespace-pre-line">{work.run_summary}</span> : null}
        <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 empty:hidden">
          {!task ? null : work.prs?.length && !BUSY.includes(work.agent_progress)
            ? <Link href={`/tasks/${task}#pull-request`} className="font-semibold">Review it</Link>
            : <Link href={`/tasks/${task}`} className="font-semibold">See the task</Link>}
          {work.prs?.map((pr) => <a key={pr.url} href={pr.url} target="_blank" rel="noreferrer">Pull request {pr.number}</a>)}
          {session ? <a href={session} target="_blank" rel="noreferrer">Open Claude Code</a> : null}
        </span>
      </span>
    </span>
  );
}

export const startEffect = (repo: string | null, client: boolean) =>
  `starts a Claude Code session on ${repo ?? "this project"}, on your Claude plan. ` +
  (client
    ? "This is a client's project, so it runs without your own keys. It can open a pull request, and cannot merge it."
    : "It can open a pull request. Only you can merge it.");

/** Under an approved spec: the button that starts an agent on it, then the agent. */
export function TaskAgent({ task, onItsPage = false }: { task: TaskAgentRow; onItsPage?: boolean }) {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slow = useSlowStart();
  const { agent_progress: progress, agent_repo: repo, task_status: status } = task;
  if (!repo) return <p className="m-0 text-[12px] text-muted">Agents cannot be started for this project from here.</p>;
  const act = (doIt: () => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await doIt();
      if (!slow.is(result) && !result.ok) setError(result.error ?? "That did not go through. Try again.");
      refresh();
    });
  };
  // With a pull request there, the way on is Ask for changes, not starting over.
  const canStart = !task.prs?.length && status !== "done" && status !== "cancelled" &&
    (!progress || !(isBusy(task) || progress === "succeeded"));
  return (
    <div className="flex flex-col items-start gap-2">
      {progress ? <AgentWork work={task} task={onItsPage ? null : task.approval_id} progress={progressOf(task)} /> : null}
      {status === "done" && !onItsPage
        ? <p className="m-0 text-[12px] text-good">Merged. This task is done. <Link href={`/tasks/${task.approval_id}`}>See it</Link></p> : null}
      {canStart ? (
        <>
          {progress ? null : <p className="m-0 text-[12px] text-muted">This {startEffect(repo, task.client)}</p>}
          <button
            type="button"
            disabled={busy || slow.waiting}
            onClick={() => act(() => startAgent(task.approval_id))}
            className="rounded-[8px] border-0 bg-accent px-3.5 py-2 text-[13px] font-semibold text-ground disabled:opacity-50"
          >
            {busy ? "Starting…" : progress ? "Start another agent" : "Start an agent"}
          </button>
          {slow.note}
        </>
      ) : null}
      {isBusy(task) && !task.stop_requested_at ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(() => stopAgent(task.approval_id))}
          className="rounded-[8px] border border-line-strong bg-transparent px-3.5 py-2 text-[13px] text-ink disabled:opacity-50"
        >
          {busy ? "Stopping…" : "Stop"}
        </button>
      ) : null}
      {error ? <p role="alert" className="m-0 text-[12px] text-bad">{error}</p> : null}
    </div>
  );
}

/** How long a start that got no answer can still go through. One took nearly 3 minutes. */
const SLOW_MS = 5 * 60_000;
const SLOW_LOOK_MS = 15_000;

/**
 * For a button that starts an agent. When the database is too slow to answer, the
 * start may still go through, so the button waits and the page keeps looking.
 */
export function useSlowStart() {
  const look = useSteadyRefresh();
  const [state, setState] = useState<"no" | "waiting" | "over">("no");
  useEffect(() => {
    if (state !== "waiting") return;
    const timer = setInterval(() => look("skip"), SLOW_LOOK_MS);
    const end = setTimeout(() => setState("over"), SLOW_MS);
    return () => { clearInterval(timer); clearTimeout(end); };
  }, [state, look]);
  return {
    waiting: state === "waiting",
    /** Takes note of an answer, and says whether it is still starting. */
    is: (result: ActionResult) => { setState(result.slow ? "waiting" : "no"); return result.slow === true; },
    note: state === "no" ? null : (
      <span role="status" className="text-[12px] text-warn">
        {state === "waiting" ? "Still starting, don't tap again. It can take a few minutes." : "It looks like it didn't start. You can try again."}
      </span>
    ),
  };
}

const STARTING_MS = 5_000;
const STOPPING_MS = 5_000;
const WORKING_MS = 20_000;

/** Looks again while an agent is on its way or working. Gives the look, for a page that has other reasons to. */
export function useAgentRecheck(progress: (AgentProgress | "stopping" | null)[]) {
  const look = useSteadyRefresh();
  const every = progress.includes("starting") ? STARTING_MS
    : progress.includes("stopping") ? STOPPING_MS
    : progress.some((p) => p === "started" || p === "running") ? WORKING_MS : null;
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(() => look("skip"), every);
    return () => clearInterval(timer);
  }, [every, look]);
  return look;
}
