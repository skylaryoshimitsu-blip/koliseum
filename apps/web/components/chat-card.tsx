"use client";

/**
 * An action a reply suggested. What it says it will do comes from the rows it
 * would act on, never from the reply, and nothing happens until Confirm.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { AgentProgress, ChatCardRow, RunStatus } from "@koliseum/core";
import { RUN_STATUS_LABEL, RunStatusDot } from "./bits.tsx";
import { confirmChatAction, dismissChatAction, type ActionResult } from "@/app/actions.ts";

const GATE = { spec: "spec", prod_merge: "production merge", prod_sql: "production SQL" };

export function ChatCard({ card }: { card: ChatCardRow }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: (id: string) => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await action(card.id);
      if (!result.ok) setError(result.error ?? "That did not go through. Try again.");
      router.refresh();
    });
  };
  const { heading, effect, done } = words(card);
  // Settled on Home or in Discord while the card was waiting.
  const overtaken = card.state === "suggested" && card.kind === "approval" && card.approval_decision !== "pending";

  return (
    <section aria-label={heading} className="mt-3 rounded-[10px] border border-line-strong bg-card p-3.5">
      <p className="m-0 text-[12px] font-semibold text-muted">
        {heading}{card.project ? <span className="font-normal text-faint"> · {card.project}</span> : null}
      </p>
      <p className="mt-1 mb-0 text-[14px] font-medium [overflow-wrap:anywhere]">{card.title}</p>
      {/* All of it, however long: what is confirmed should be seen. */}
      {card.detail ? (
        <p className="mt-1.5 mb-0 text-[12px] whitespace-pre-line text-muted [overflow-wrap:anywhere]">
          {card.detail}
        </p>
      ) : null}
      {card.state === "confirmed" ? <div className="mt-2.5 text-[12px] text-good">{done}</div>
        : card.state === "dismissed" ? <p className="mt-2.5 mb-0 text-[12px] text-faint">Dismissed. Nothing was done.</p>
        : overtaken ? <p className="mt-2.5 mb-0 text-[12px] text-faint">Already {card.approval_decision} somewhere else.</p>
        : (
          <>
            <p className="mt-2.5 mb-0 text-[12px] text-muted">{effect}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => run(confirmChatAction)}
                className="rounded-[8px] border-0 bg-accent px-3.5 py-2 text-[13px] font-semibold text-ground disabled:opacity-50"
              >
                {busy ? "Working…" : "Confirm"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(dismissChatAction)}
                className="rounded-[8px] border border-line-strong bg-card px-3.5 py-2 text-[13px] text-ink disabled:opacity-50"
              >
                Dismiss
              </button>
            </div>
          </>
        )}
      {error ? <p role="alert" className="mt-2 mb-0 text-[12px] text-bad">{error}</p> : null}
    </section>
  );
}

/** How the run went, once it has finished. The chat looks again until then. */
function RunResult({ card: { run_status: status, run_summary: summary } }: { card: ChatCardRow }) {
  if (!status) return <>Started. <Link href="/automations">See the result on Automations</Link></>;
  return (
    <span role="status" className="flex gap-2 text-[13px]">
      <RunStatusDot status={status} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-semibold text-ink">{status === "running" ? "Running now…" : RUN_STATUS_LABEL[status]}</span>
        {summary ? <span className={`block ${status === "failed" ? "text-bad" : "text-muted"}`}>{summary}</span> : null}
      </span>
    </span>
  );
}

const PROGRESS: Record<AgentProgress, { says: string; dot: RunStatus }> = {
  starting: { says: "Starting…", dot: "running" },
  started: { says: "Started", dot: "running" },
  running: { says: "Working on it", dot: "running" },
  succeeded: { says: "Finished", dot: "succeeded" },
  failed: { says: "Could not finish", dot: "failed" },
  cancelled: { says: "Stopped early", dot: "cancelled" },
  stale: { says: "Went quiet. Open the session to see where it stopped.", dot: "stale" },
  quiet: { says: "Started, but not heard from. Open the session to see why.", dot: "stale" },
  refused: { says: "Did not start", dot: "failed" },
  unclear: { says: "It may have started. Look in Claude Code before trying again.", dot: "stale" },
};

/** The agent a card started: how it is doing, its session and its pull requests. */
function AgentWork({ card }: { card: ChatCardRow }) {
  const { says, dot } = PROGRESS[card.agent_progress ?? "starting"];
  const session = card.session_url ?? (card.agent_progress === "unclear" ? "https://claude.ai/code" : null);
  return (
    <span role="status" className="flex gap-2 text-[13px]">
      <RunStatusDot status={dot} />
      <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
        <span className="font-semibold text-ink">{says}</span>
        {card.agent_error ? <span className="block text-bad">{card.agent_error}</span> : null}
        {card.run_summary ? <span className="block whitespace-pre-line">{card.run_summary}</span> : null}
        <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 empty:hidden">
          {card.prs?.map((pr) => <a key={pr.url} href={pr.url} target="_blank" rel="noreferrer">Pull request {pr.number}</a>)}
          {session ? <a href={session} target="_blank" rel="noreferrer">Open Claude Code</a> : null}
        </span>
      </span>
    </span>
  );
}

function words(card: ChatCardRow) {
  if (card.kind === "task") {
    return {
      heading: "Make a task",
      effect: "Confirm makes this task and asks for your approval on Home. It does not start the agent.",
      done: <>Task made. <Link href="/">See its approval on Home</Link></>,
    };
  }
  if (card.kind === "automation") {
    return {
      heading: "Run an automation",
      effect: `Confirm runs it once, now.${card.automation_on ? "" : " It is switched off, and stays off."}` +
        (card.notify === "home" ? "" : " It can post to Discord."),
      done: <RunResult card={card} />,
    };
  }
  if (card.kind === "start") {
    return {
      heading: "Start an agent",
      effect: `Confirm starts a Claude Code session on ${card.agent_repo ?? "this project"}, on your Claude plan. ` +
        "It can open a pull request. It cannot merge or deploy.",
      done: <AgentWork card={card} />,
    };
  }
  const gate = GATE[card.gate_type ?? "spec"];
  return card.decision === "approved"
    ? {
      heading: `Approve a ${gate}`,
      effect: `Confirm approves this ${gate}. An agent waiting on it can go ahead.`,
      done: "Approved.",
    }
    : {
      heading: `Reject a ${gate}`,
      effect: `Confirm rejects this ${gate}. An agent waiting on it is told no.`,
      done: "Rejected.",
    };
}
