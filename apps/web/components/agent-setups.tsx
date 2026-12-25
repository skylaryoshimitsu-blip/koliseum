"use client";

/** On the Agents screen: the setups an agent can run with, and how to make one in Claude Code. */

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AGENT_INSTRUCTIONS } from "@koliseum/core";
import type { AgentsData } from "@/lib/shapes.ts";
import { addAgentSetup, removeAgentSetup, type ActionResult } from "@/app/actions.ts";
import { SUPABASE_URL } from "@/lib/supabase/env.ts";
import { FIELD, Panel, QUIET, SOLID } from "./bits.tsx";

/** What an agent runs with unless another setup is picked. */
export const STANDARD = "Standard";
const SECRETS = `https://supabase.com/dashboard/project/${new URL(SUPABASE_URL).hostname.split(".")[0]}/functions/secrets`;

export function AgentSetups({ data: { setups, agents } }: { data: AgentsData }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  /** The one whose steps are open: a key, or the name of one just added. */
  const [open, setOpen] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (doIt: () => Promise<ActionResult>, then?: () => void) => {
    setError(null);
    start(async () => {
      const result = await doIt().catch(() => ({ ok: false, error: undefined }));
      if (!result.ok) return setError(result.error ?? "That did not go through. Try again.");
      then?.();
      router.refresh();
    });
  };

  return (
    <Panel title="Setups">
      <p className="m-0 text-[13px] text-muted">
        A setup is the model an agent runs on and the accounts it can use. Pick one on the agent, under Runs with.
      </p>
      <ul className="mt-3 mb-0 flex list-none flex-col gap-3 p-0 text-[13px]">
        <li><span className="font-semibold">{STANDARD}</span> <span className="text-muted">· what every agent uses unless you pick another</span></li>
        {setups.map((s) => {
          const users = agents.filter((a) => a.setup_id === s.id).map((a) => a.name);
          const shown = open === s.id || open === s.name;
          return (
            <li key={s.id} className="border-t border-line pt-3">
              <span className="font-semibold [overflow-wrap:anywhere]">{s.name}</span>{" "}
              <span className="text-muted">· {users.length ? `used by ${users.join(", ")}` : "not used yet"}</span>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? null : s.id)} className={QUIET}>
                  {shown ? "Hide the steps" : "Show the steps"}
                </button>
                {users.length ? null : (
                  <button type="button" disabled={busy} onClick={() => act(() => removeAgentSetup(s.id))} className={QUIET}>Remove</button>
                )}
              </div>
              {shown ? <Steps name={s.name} secret={`AGENT_SETUP_${s.key}`} /> : null}
            </li>
          );
        })}
      </ul>
      {adding ? (
        <form
          className="mt-3 flex flex-col gap-3 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => addAgentSetup(name), () => { setOpen(name.trim()); setName(""); setAdding(false); });
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            Name of the setup, such as its model
            <input required autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={SOLID}>{busy ? "Adding…" : "Add and show the steps"}</button>
            <button type="button" disabled={busy} onClick={() => { setError(null); setAdding(false); }} className={QUIET}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" onClick={() => { setError(null); setAdding(true); }} className={`${QUIET} mt-3`}>Add a setup</button>}
      {error ? <p role="alert" className="mt-2 mb-0 text-[13px] text-bad">{error}</p> : null}
    </Panel>
  );
}

function Steps({ name, secret }: { name: string; secret: string }) {
  return (
    <div className="mt-3 rounded-[10px] border border-line bg-card p-3">
      <p className="m-0">Do this once, on a computer. It takes one scheduled task and two secrets.</p>
      <p className="mt-3 mb-0 font-semibold">First, make the scheduled task</p>
      <ol className="mt-1 mb-0 list-outside list-decimal space-y-1.5 pl-6">
        <li>
          Open <a href="https://claude.ai/code/routines" target="_blank" rel="noreferrer">claude.ai/code/routines</a> and click New task.
          If the page stays blank, use the Claude desktop app: Code, then Scheduled, then New task, then Cloud.
        </li>
        <li>Name: <Copy text={`Koliseum builder: ${name}`} /></li>
        <li>Instructions: <Copy text={AGENT_INSTRUCTIONS}>the ones every agent has</Copy></li>
        <li>Model: pick the one you want, next to the instructions.</li>
        <li>Trigger: API, and nothing else.</li>
        <li>Repository: agent-kit only. The agent adds the project&apos;s repo itself.</li>
        <li>
          Cloud environment: Agent Kit, for the same keys as now. Any other must also hold KOLISEUM_INGEST_SECRET, or Koliseum
          cannot follow the agent.
        </li>
        <li>Advanced settings, then Connectors: remove every account this agent should not use.</li>
        <li>Click Create, and copy the token. It is shown only once.</li>
        <li>Open the menu next to the task&apos;s name, then Edit. Under Trigger, copy the Fire URL.</li>
      </ol>
      <p className="mt-3 mb-0 font-semibold">Then save the two secrets</p>
      <ol start={11} className="mt-1 mb-0 list-outside list-decimal space-y-1.5 pl-6">
        <li>Open <a href={SECRETS} target="_blank" rel="noreferrer">Koliseum&apos;s function secrets</a>.</li>
        <li>Add <Copy text={`${secret}_FIRE_URL`} /> with the Fire URL.</li>
        <li>Add <Copy text={`${secret}_TOKEN`} /> with the token, and save.</li>
      </ol>
      <p className="mt-3 mb-0 text-muted">Then pick {name} under Runs with. If a secret is missing, the agent does not start and says which.</p>
    </div>
  );
}

/** Text to copy, or a name for text too long to show. */
function Copy({ text, children }: { text: string; children?: ReactNode }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      {children ?? <code className="[overflow-wrap:anywhere]">{text}</code>}{" "}
      <button
        type="button" aria-label={`Copy ${children ? "the instructions" : text}`}
        onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}
        className="rounded-[6px] border border-line bg-transparent px-2 py-0.5 text-[12px] text-ink"
      >
        {copied ? "Copied" : "Copy"}
      </button>
      {copied === false ? <textarea readOnly value={text} rows={4} aria-label="Text to copy" className={`${FIELD} mt-1 w-full`} /> : null}
    </>
  );
}
