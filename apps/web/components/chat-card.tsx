"use client";

/**
 * An action a reply suggested. What it says it will do comes from the rows it
 * would act on, never from the reply, and nothing happens until a button is tapped.
 */

import Link from "next/link";
import { useState, useTransition } from "react";
import type { ChatCardRow, ChatSpecRow, TaskAgentRow } from "@koliseum/core";
import { useRefresh } from "./refresh.tsx";
import { AgentWork, startEffect, TaskAgent, useSlowStart } from "./agent-work.tsx";
import { RUN_STATUS_LABEL, RunStatusDot } from "./bits.tsx";
import { confirmChatAction, dismissChatAction, type ActionResult } from "@/app/actions.ts";

const GATE = { spec: "spec", prod_merge: "production merge", prod_sql: "production SQL" };

export function ChatCard({ card, spec, task }: {
  card: ChatCardRow;
  /** For a task card, once confirmed: where its spec stands, and once approved, its agent. */
  spec: ChatSpecRow | undefined;
  task: TaskAgentRow | undefined;
}) {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slow = useSlowStart();
  const run = (action: (id: string) => Promise<ActionResult>, startsAgent = false) => {
    setError(null);
    start(async () => {
      const result = await action(card.id);
      if (startsAgent && slow.is(result)) return refresh();
      if (!result.ok) {
        setError(result.slow ? "No answer came, so it may have gone through. Look again before you retry."
          : result.error ?? "That did not go through. Try again.");
      }
      refresh();
    });
  };
  const { heading, effect, done } = words(card, spec, task);
  // One tap for a task an agent can take; the rest is as it was.
  const starts = card.kind === "task" && card.agent_repo !== null;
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
            {card.files.length > 0 ? (
              <p className="mt-1.5 mb-0 text-[12px] text-muted [overflow-wrap:anywhere]">
                Files that go with it: {card.files.join(", ")}
              </p>
            ) : null}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || slow.waiting}
                onClick={() => run((id) => confirmChatAction(id, starts), starts || card.kind === "start")}
                className="rounded-[8px] border-0 bg-accent px-3.5 py-2 text-[13px] font-semibold text-ground disabled:opacity-50"
              >
                {busy ? "Working…" : starts ? "Approve and start" : "Confirm"}
              </button>
              {starts ? (
                <button
                  type="button"
                  disabled={busy || slow.waiting}
                  onClick={() => run((id) => confirmChatAction(id))}
                  className="rounded-[8px] border border-line-strong bg-card px-3.5 py-2 text-[13px] text-ink disabled:opacity-50"
                >
                  Decide later
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy || slow.waiting}
                onClick={() => run(dismissChatAction)}
                className="rounded-[8px] border border-line-strong bg-card px-3.5 py-2 text-[13px] text-ink disabled:opacity-50"
              >
                Dismiss
              </button>
              {slow.note}
            </div>
          </>
        )}
      {error ? <p role="alert" className="mt-2 mb-0 text-[12px] text-bad">{error}</p> : null}
    </section>
  );
}

/** How the run went, once it has finished. The chat looks again until then. */
function RunResult({ card: { run_status: status, run_summary: summary } }: { card: ChatCardRow }) {
  if (!status) return <>Started. <Link href="/settings/automations">See the result in Settings, Automations</Link></>;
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

function words(card: ChatCardRow, spec: ChatSpecRow | undefined, task: TaskAgentRow | undefined) {
  if (card.kind === "task") {
    return {
      heading: card.agent_repo ? "A plan for an agent" : "Make a task",
      effect: card.agent_repo ? `Approving it ${startEffect(card.agent_repo, card.client)} Decide later leaves it waiting on Home.`
        : "Confirm makes this task and asks for your approval on Home. Agents cannot be started for this project from here.",
      done: task ? <><p className="mt-0 mb-2">Spec approved.</p><TaskAgent task={task} /></>
        : spec?.decision === "rejected" ? <span className="text-faint">Spec rejected.</span>
        : <>Task made. <Link href="/#waiting">Approve its spec on Home</Link></>,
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
      effect: `Confirm ${startEffect(card.agent_repo, card.client)}`,
      done: <AgentWork work={card} task={card.approval_id} />,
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
