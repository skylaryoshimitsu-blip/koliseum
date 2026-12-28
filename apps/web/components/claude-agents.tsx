"use client";

/** The agents that run in Claude by themselves: what the last run said, and the way to it. */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ClaudeAgentRow } from "@koliseum/core";
import { handleClaudeAgent } from "@/app/actions.ts";
import { Panel, QUIET, sinceWords, SOLID } from "./bits.tsx";

export const CLAUDE_STATE: Record<ClaudeAgentRow["state"], { says: string; tone: string }> = {
  new: { says: "No report yet", tone: "text-faint" },
  started: { says: "Working", tone: "text-accent" },
  waiting: { says: "Waiting for you", tone: "text-warn" },
  finished: { says: "Finished", tone: "text-good" },
  failed: { says: "Failed", tone: "text-bad" },
  missed: { says: "Didn't run", tone: "text-bad" },
  quiet: { says: "Went quiet", tone: "text-bad" },
};
const NEXT = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric" });

export function ClaudeAgents({ agents, at }: { agents: ClaudeAgentRow[]; at: Date }) {
  return (
    <>
      <h2 className="mt-1 mb-0 text-[13px] font-semibold text-muted">Run by Claude</h2>
      {agents.map((a) => <ClaudeAgent key={a.key} agent={a} at={at} />)}
    </>
  );
}

function ClaudeAgent({ agent, at }: { agent: ClaudeAgentRow; at: Date }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { says, tone } = CLAUDE_STATE[agent.state];
  const open = agent.handled_at === null && ["waiting", "failed", "missed", "quiet"].includes(agent.state);
  const link = agent.session_id && agent.state !== "missed"
    ? { href: `https://claude.ai/code/${agent.session_id}`, says: open && agent.state === "waiting" ? "Answer in Claude" : "Open in Claude" }
    : { href: `https://claude.ai/code/routines/${agent.task_id}`, says: "Open its task in Claude" };
  const handled = () => {
    setError(null);
    start(async () => {
      const result = await handleClaudeAgent(agent.key).catch(() => ({ ok: false, error: undefined }));
      if (!result.ok) setError(result.error ?? "That did not go through. Try again.");
      router.refresh();
    });
  };

  return (
    <div id={`at-claude-${agent.key}`} className="scroll-mt-4">
      <Panel
        title={agent.name} tone={open ? "warn" : "plain"}
        action={<span className={`text-[12px] ${agent.handled_at ? "text-faint" : tone}`}>{agent.handled_at ? "Handled" : says}</span>}
      >
        <p className="m-0 text-[12px] text-faint">
          {agent.schedule}, Manila time{agent.next_due_at ? `. Next: ${NEXT.format(new Date(agent.next_due_at))}` : ""}
        </p>
        {agent.state === "new" ? null : (
          <div className="mt-3 border-t border-line pt-3 text-[13px]">
            {agent.reported_at ? <p className="mt-0 mb-1.5 text-[12px] text-faint">Last report · {sinceWords(agent.reported_at, at)}</p> : null}
            <p className="m-0 [overflow-wrap:anywhere]">
              {agent.state === "missed" ? "It was due and Koliseum heard nothing. You may have reached your Claude usage limit. You can run it again in Claude."
                : agent.state === "quiet" ? "It started, but hasn't said how it ended. Open it in Claude to see."
                : agent.summary ?? "It's working now."}
            </p>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <a href={link.href} target="_blank" rel="noreferrer" className={open ? SOLID : QUIET}>{link.says} <span aria-hidden="true">↗</span></a>
          {open ? <button type="button" disabled={busy} onClick={handled} className={QUIET}>{busy ? "Saving…" : "Mark as handled"}</button> : null}
        </div>
        {error ? <p role="alert" className="mt-2 mb-0 text-[13px] text-bad">{error}</p> : null}
      </Panel>
    </div>
  );
}
