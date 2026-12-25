"use client";

/** On a task's page: the database changes its project still needs, with their SQL, and applying them. */

import { useCallback, useEffect, useState } from "react";
import type { ApplyResult, DatabaseView } from "@koliseum/core";
import { Panel, QUIET, SOLID } from "./bits.tsx";
import { callFunction, wordsOf } from "@/lib/call-function.ts";

const count = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

export function DatabaseChanges({ approval }: { approval: string }) {
  const [view, setView] = useState<DatabaseView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"look" | "confirm" | "applying">("look");
  const [done, setDone] = useState(0);

  const look = useCallback(async () => {
    try {
      setView(await callFunction<DatabaseView>("database-changes", { approval }));
      return null;
    } catch (e) {
      // Without a fresh look there is nothing safe to apply.
      setView(null);
      return wordsOf(e);
    }
  }, [approval]);

  useEffect(() => {
    const timer = setTimeout(async () => setError(await look()), 0);
    return () => clearTimeout(timer);
  }, [look]);

  async function apply(view: DatabaseView) {
    setStep("applying");
    setError(null);
    let said: string | null = null;
    try {
      const result = await callFunction<ApplyResult>("database-changes", {
        approval, apply: view.waiting.map(({ name, sha }) => ({ name, sha })),
      });
      setDone(result.applied.length);
      said = result.error ?? null;
    } catch (e) {
      said = wordsOf(e);
    }
    const unread = await look();
    setError(said ?? unread);
    setStep("look");
  }

  const waiting = view?.waiting ?? [];
  const deleting = waiting.some((c) => c.deletes);
  return (
    <Panel title="Database changes">
      <div className="flex flex-col items-start gap-3 text-[13px]">
        <div role="status" className="empty:hidden">
          {done > 0 ? <p className="m-0 font-semibold text-good">{count(done)} applied.</p> : null}
          {!view && !error ? <p className="m-0 text-muted">Looking at the repo and the database…</p> : null}
          {view && waiting.length === 0 ? (
            <p className="m-0 text-muted">
              {view.applied.length > 0 ? "The database is up to date." : "None yet. They appear here once you merge them."}
            </p>
          ) : null}
        </div>
        {error ? <p role="alert" className="m-0 text-bad [overflow-wrap:anywhere]">{error}</p> : null}

        {waiting.length > 0 ? (
          <>
            <p className="m-0">{count(waiting.length)} merged, not applied yet. Read the SQL first.</p>
            {waiting.map((c) => (
              <section key={c.name} aria-label={c.name} className="w-full">
                <h3 className="m-0 text-[13px] font-semibold [overflow-wrap:anywhere]">{c.name}</h3>
                {c.deletes ? <p className="mt-1 mb-0 font-semibold text-bad">This can delete data or tables.</p> : null}
                {/* Wrapped, so a phone hides none of it. Focusable, so the keyboard can scroll it. */}
                <pre tabIndex={0} className="mt-1.5 mb-0 max-h-[420px] overflow-auto whitespace-pre-wrap rounded-[8px] border border-line bg-card p-3 text-[12px] leading-[1.5] [font-variant-ligatures:none] [overflow-wrap:anywhere]"><code>{c.sql}</code></pre>
              </section>
            ))}
          </>
        ) : null}
        {view?.edited.map((name) => (
          <p key={name} className="m-0 text-muted [overflow-wrap:anywhere]">
            {name} was edited after it was applied. The edit is not in the database: it needs a new file.
          </p>
        ))}

        {waiting.length > 0 && step === "look" ? (
          <button type="button" onClick={() => { setError(null); setDone(0); setStep("confirm"); }} className={SOLID}>
            Apply {count(waiting.length)}
          </button>
        ) : null}
        {view && step !== "look" ? (
          <div className="flex flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
            <p className="m-0">
              Apply {count(waiting.length)} to the live database?
              {deleting ? <strong className="text-bad"> This can delete data or tables, and Koliseum cannot undo it.</strong> : " Koliseum cannot undo it."}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={step === "applying"} onClick={() => apply(view)} className={SOLID}>
                {step === "applying" ? "Applying…" : "Yes, apply"}
              </button>
              <button type="button" disabled={step === "applying"} onClick={() => setStep("look")} className={QUIET}>Not yet</button>
            </div>
          </div>
        ) : null}
        {error && step === "look" ? (
          <button type="button" onClick={async () => setError(await look())} className={QUIET}>Look again</button>
        ) : null}
      </div>
    </Panel>
  );
}
