"use client";

/** New project: say what it is, see what will be made, then one tap makes it. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { NewProjectPlan, NewProjectResult } from "@koliseum/core";
import type { UnfinishedProject } from "@/lib/shapes.ts";
import { approveAgentJob, type ActionResult } from "@/app/actions.ts";
import { callFunction, wordsOf } from "@/lib/call-function.ts";
import { useSlowStart } from "./agent-work.tsx";
import { Panel, QUIET, SOLID } from "./bits.tsx";

const FIELD = "rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[14px] text-ink";
type Created = Extract<NewProjectResult, { state: "created" }>;

export function NewProject({ unfinished }: { unfinished: UnfinishedProject | null }) {
  const router = useRouter();
  const [name, setName] = useState(unfinished?.name ?? "");
  const [kind, setKind] = useState<"zenyra" | "personal">(unfinished?.kind ?? "zenyra");
  const [about, setAbout] = useState(unfinished?.about ?? "");
  const [database, setDatabase] = useState(unfinished?.with_database ?? false);
  const [plan, setPlan] = useState<NewProjectPlan | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(unfinished?.error ?? null);

  const send = async (confirm: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (!confirm) {
        setPlan(await callFunction<NewProjectPlan>("new-project", { name, kind, about, database }));
      } else {
        const result = await callFunction<NewProjectResult>("new-project", { name, kind, about, database, confirm });
        if (result.state === "created") {
          setCreated(result);
          router.refresh();
        } else {
          setPlan((p) => p && { ...p, repoMade: result.repoMade });
          setError(result.error);
        }
      }
    } catch (e) {
      setError(wordsOf(e));
    }
    setBusy(false);
  };

  return (
    <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header>
        <Link href="/" className="text-[13px]">← Home</Link>
        <h1 className="mt-2 mb-0 text-[26px] font-bold tracking-[-0.01em]">New project</h1>
      </header>
      {created ? <Done name={plan?.name ?? name} created={created} /> : plan ? (
        <Panel title="What will be created">
          <ul className="m-0 list-disc space-y-1.5 pl-5 text-[13px]">
            <li>
              {plan.repoMade ? "Already made: the private GitHub repo " : "A private GitHub repo: "}
              <span className="font-medium [overflow-wrap:anywhere]">{plan.repo}</span>
            </li>
            <li>A Vercel project connected to it: <span className="font-medium">{plan.repo.split("/")[1]}</span>. Its free vercel.app address stays empty until you merge the first version.</li>
            {plan.database ? (
              <li>
                A free Supabase database in Singapore, connected to it. It pauses after a week without use.
              </li>
            ) : null}
            <li>The project <span className="font-medium">{plan.name}</span> in Koliseum, which agents may work on</li>
          </ul>
          <p className="mt-3 mb-0 text-[13px] text-muted">
            {plan.database ? "Nothing to pay." : "No database, and nothing to pay."} No agent starts yet: you decide that next.
          </p>
          {error ? <p role="alert" className="mt-3 mb-0 text-[13px] text-bad [overflow-wrap:anywhere]">{error}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void send(true)} className={SOLID}>
              {busy ? (plan.database ? "Creating, up to 2 minutes…" : "Creating…") : error ? "Try again" : "Approve and create"}
            </button>
            <button type="button" disabled={busy} onClick={() => { setPlan(null); setError(null); }} className={QUIET}>Back</button>
          </div>
        </Panel>
      ) : (
        <Panel title={unfinished ? "Not finished yet" : "What it is"}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(false); }}>
            {error ? <p role="alert" className="m-0 text-[13px] text-bad [overflow-wrap:anywhere]">{error}</p> : null}
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              Name
              <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              Kind
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className={FIELD}>
                <option value="zenyra">Zenyra</option>
                <option value="personal">Personal</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              What it should do
              <textarea required maxLength={10_000} rows={8} value={about} onChange={(e) => setAbout(e.target.value)} className={`${FIELD} resize-y`} />
            </label>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" checked={database} onChange={(e) => setDatabase(e.target.checked)} className="mt-0.5" />
              <span>Add a database <span className="text-muted">(Supabase, free). For anything that must remember what people enter.</span></span>
            </label>
            <button type="submit" disabled={busy} className={`${SOLID} self-start`}>
              {busy ? "Checking…" : "See what will be created"}
            </button>
          </form>
        </Panel>
      )}
    </div>
  );
}

function Done({ name, created }: { name: string; created: Created }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slow = useSlowStart();
  const begin = () => {
    setError(null);
    start(async () => {
      const result = await approveAgentJob(created.approvalId).catch((): ActionResult => ({ ok: false }));
      if (slow.is(result)) return;
      if (result.ok) router.push(`/tasks/${created.approvalId}`);
      else setError(result.error ?? "That did not go through. Try again.");
    });
  };
  return (
    <Panel title={`${name} is created`}>
      <p className="m-0 text-[13px]">
        <a href={`https://github.com/${created.repo}`} target="_blank" rel="noreferrer">GitHub repo</a>
        {" · "}
        <Link href={`/projects/${created.projectId}`}>Project page</Link>
      </p>
      <p className="mt-3 mb-0 text-[13px]">
        Next: an agent builds the first version from what you wrote and opens a pull request for you to merge.
      </p>
      {error ? <p role="alert" className="mt-3 mb-0 text-[13px] text-bad">{error}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy || slow.waiting} onClick={begin} className={SOLID}>{busy ? "Starting…" : "Start the agent"}</button>
        {slow.note ?? <span className="text-[12px] text-muted">Or later: it waits for you on Home.</span>}
      </div>
    </Panel>
  );
}
