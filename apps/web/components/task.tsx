"use client";

/** A task's page: its agent, its pull requests with the merge button, and its spec. */

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { MergeResult, PullView, RunStatus, TaskAgentRow, TaskPull } from "@koliseum/core";
import { isBusy, progressOf, TaskAgent, useAgentRecheck } from "./agent-work.tsx";
import { Panel, RunStatusDot } from "./bits.tsx";
import { Markdown } from "./markdown.tsx";
import { requestChanges } from "@/app/actions.ts";
import { createClient } from "@/lib/supabase/client.ts";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/env.ts";

export function Task({ task }: { task: TaskAgentRow }) {
  useAgentRecheck([progressOf(task)]);
  const busy = isBusy(task);
  const finished = task.task_status === "done" || task.task_status === "cancelled";
  return (
    <>
      <Panel title="Agent">
        <TaskAgent task={task} onItsPage />
        {task.changes ? (
          <div className="mt-3 text-[13px]">
            <p className="m-0 font-semibold">What you asked it to change</p>
            <p className="mt-1 mb-0 whitespace-pre-line text-muted [overflow-wrap:anywhere]">{task.changes}</p>
          </div>
        ) : null}
      </Panel>
      {/* Where "Review and merge" lands, past the menu on a phone. */}
      <div id="pull-request" className="flex scroll-mt-4 flex-col gap-5 empty:hidden">
        {/* The key starts it afresh with each agent, and when that ends: its commits may have changed. */}
        {task.prs?.map((pr) => (
          <Pull
            key={`${pr.url} ${task.changed_at} ${busy}`} approval={task.approval_id} url={pr.url} number={pr.number}
            busy={busy} finished={finished} unsent={task.agent_progress === "refused" ? task.changes : null}
          />
        ))}
      </div>
      <Panel title="Approved spec">
        {task.detail ? <Markdown text={task.detail} /> : <p className="m-0 text-[13px] text-muted">No spec was written down.</p>}
      </Panel>
    </>
  );
}

const CHECK: Record<PullView["checks"][number]["conclusion"], { says: string; dot: RunStatus }> = {
  success: { says: "passed", dot: "succeeded" },
  failure: { says: "failed", dot: "failed" },
  timed_out: { says: "timed out", dot: "failed" },
  cancelled: { says: "was cancelled", dot: "cancelled" },
  neutral: { says: "did not apply", dot: "cancelled" },
  pending: { says: "is running", dot: "running" },
};

/** How often to look again while a check or a deploy is going, and for how long. */
const LOOK_MS = 8_000;
const LOOKS = 100;

async function ask<T>(body: Record<string, string>): Promise<T> {
  const { data: { session } } = await createClient().auth.getSession();
  const response = await fetch(`${SUPABASE_URL}/functions/v1/pull-request`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${session?.access_token ?? ""}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? "That did not go through. Try again.");
  return answer;
}

const wordsOf = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError) ? e.message : "Koliseum could not be reached. Try again.";

function Pull({ approval, url, number, busy, finished, unsent }: {
  approval: string; url: string; number: number;
  /** An agent on this task may still push to it. */
  busy: boolean;
  finished: boolean;
  /** Changes no agent took on, to send again without retyping. */
  unsent: string | null;
}) {
  const router = useRouter();
  const [pull, setPull] = useState<TaskPull | null>(null);
  const [looks, setLooks] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"look" | "confirm" | "merging" | "changes" | "sending">("look");
  const [changes, setChanges] = useState(unsent ?? "");

  const look = useCallback(async () => {
    try {
      setPull(await ask<TaskPull>({ approval, url }));
      setError(null);
    } catch (e) {
      setError(wordsOf(e));
    }
    setLooks((n) => n + 1);
  }, [approval, url]);

  const changing = !pull || pull.waiting !== null || pull.live?.state === "building";
  useEffect(() => {
    if (looks > 0 && (!changing || error || looks >= LOOKS)) return;
    const timer = setTimeout(look, looks === 0 ? 0 : LOOK_MS);
    return () => clearTimeout(timer);
  }, [look, looks, changing, error]);

  async function merge(sha: string) {
    setStep("merging");
    let said: string | null = null;
    try {
      const result = await ask<MergeResult>({ approval, url, merge: sha });
      if (result.state !== "merged") said = result.error;
    } catch (e) {
      said = wordsOf(e);
    }
    await look();
    if (said) setError(said);
    setStep("look");
    router.refresh();
  }

  async function send() {
    setStep("sending");
    setError(null);
    const result = await requestChanges(approval, url, changes).catch(() => ({ ok: false, error: undefined }));
    if (!result.ok) {
      setError(result.error ?? "That did not go through. Try again.");
      setStep("changes");
    }
    router.refresh();
  }

  const onGitHub = <a href={url} target="_blank" rel="noreferrer">Open on GitHub</a>;
  const again = (
    <button type="button" onClick={() => { setError(null); void look(); }} className={QUIET}>Look again</button>
  );
  if (!pull) {
    return (
      <Panel title={`Pull request ${number}`}>
        <div className="flex flex-col items-start gap-2 text-[13px]">
          {error ? <p role="alert" className="m-0 text-bad">{error}</p> : <p role="status" className="m-0 text-muted">Looking at it on GitHub…</p>}
          {error ? again : null}
          {onGitHub}
        </div>
      </Panel>
    );
  }

  return (
    <Panel title={`Pull request ${pull.number}`}>
      <div className="flex flex-col items-start gap-3 text-[13px]">
        <div>
          <p className="m-0 font-semibold [overflow-wrap:anywhere]">{pull.title}</p>
          <p className="mt-1 mb-0 text-[12px] text-muted">
            {pull.changedFiles} {pull.changedFiles === 1 ? "file" : "files"} changed, {pull.additions} lines added, {pull.deletions} removed.
            Commit <code>{pull.headSha.slice(0, 7)}</code>
          </p>
        </div>

        {pull.checks.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {pull.checks.map((c, i) => (
              <li key={i} className="flex items-center gap-2">
                <RunStatusDot status={CHECK[c.conclusion].dot} />
                <span>{c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a> : c.name} {CHECK[c.conclusion].says}</span>
              </li>
            ))}
          </ul>
        ) : <p className="m-0 text-muted">No checks have reported on it.</p>}

        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1">
          {pull.previews.map((p, i) => (
            <a key={p} href={p} target="_blank" rel="noreferrer" className="font-semibold">
              Open the preview{pull.previews.length > 1 ? ` ${i + 1}` : ""}
            </a>
          ))}
          {onGitHub}
        </p>

        <div role="status" className="empty:hidden">
          {pull.state === "closed" ? "Closed without merging." : null}
          {pull.state === "merged" ? <Landed live={pull.live} waited={looks >= LOOKS} /> : null}
          {pull.state === "open" && step === "look" ? (busy
            ? <span className="text-muted">An agent is still working. You can merge when it has finished.</span>
            : pull.blocked
            ? <span className="text-bad">It cannot be merged from here. {pull.blocked}</span>
            : pull.waiting ? <span className="text-muted">{pull.waiting}</span> : null) : null}
        </div>
        {error ? <p role="alert" className="m-0 text-bad">{error}</p> : null}

        {pull.state === "open" && !busy && step === "look" ? (
          <div className="flex flex-wrap gap-2 empty:hidden">
            {!pull.blocked && !pull.waiting
              ? <button type="button" onClick={() => { setError(null); setStep("confirm"); }} className={SOLID}>Merge</button> : null}
            {!finished
              ? <button type="button" onClick={() => { setError(null); setStep("changes"); }} className={QUIET}>Ask for changes</button> : null}
          </div>
        ) : null}
        {step === "changes" || step === "sending" ? (
          <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex w-full flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
            <label htmlFor={`changes-${number}`} className="font-semibold">What should change?</label>
            {/* 16px, or an iPhone zooms in when it is tapped. */}
            <textarea
              id={`changes-${number}`} value={changes} onChange={(e) => setChanges(e.target.value)}
              rows={4} maxLength={4000} required autoFocus disabled={step === "sending"}
              className="w-full rounded-[8px] border border-line-strong bg-transparent p-2.5 text-[16px] text-ink"
            />
            <p className="m-0 text-[12px] text-muted">A new agent makes these changes on this same pull request. It uses your Claude plan.</p>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={step === "sending" || !changes.trim()} className={SOLID}>
                {step === "sending" ? "Sending…" : "Send to an agent"}
              </button>
              <button type="button" disabled={step === "sending"} onClick={() => { setError(null); setStep("look"); }} className={QUIET}>Cancel</button>
            </div>
          </form>
        ) : null}
        {step === "confirm" || step === "merging" ? (
          <div className="flex flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
            <p className="m-0">
              Merge pull request {pull.number} into {pull.base}?
              {pull.checks.some((c) => /vercel/i.test(c.name)) ? pull.client ? " This updates the client's live app." : " This also puts it live." : ""}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={step === "merging"} onClick={() => merge(pull.headSha)} className={SOLID}>
                {step === "merging" ? "Merging…" : "Yes, merge it"}
              </button>
              <button type="button" disabled={step === "merging"} onClick={() => setStep("look")} className={QUIET}>Not yet</button>
            </div>
          </div>
        ) : null}
        {step === "look" && (error || pull.blocked || (changing && looks >= LOOKS)) ? again : null}
      </div>
    </Panel>
  );
}

function Landed({ live, waited }: { live: PullView["live"]; waited: boolean }) {
  if (!live) return <span className="font-semibold text-good">Merged</span>;
  if (live.state === "live") {
    return (
      <span className="flex flex-wrap gap-x-4">
        <span className="font-semibold text-good">Merged and live</span>
        {live.url ? <a href={live.url} target="_blank" rel="noreferrer">Open the live site</a> : null}
      </span>
    );
  }
  if (live.state === "failed") {
    return <span className="text-bad"><span className="font-semibold">Merged, but the deploy failed.</span> The site still runs the version before it.</span>;
  }
  return (
    <span>
      <span className="font-semibold text-good">Merged.</span>{" "}
      <span className="text-muted">{waited ? "The deploy has not finished. Check it on Vercel." : "Going live…"}</span>
    </span>
  );
}

const SOLID = "rounded-[8px] border-0 bg-accent px-3.5 py-2 text-[13px] font-semibold text-ground disabled:opacity-50";
const QUIET = "rounded-[8px] border border-line bg-transparent px-3.5 py-2 text-[13px] text-ink disabled:opacity-50";
