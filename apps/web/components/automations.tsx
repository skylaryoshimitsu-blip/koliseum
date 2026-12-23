"use client";

/**
 * The Automations screen: one row per automation, with its switch and Run now.
 *
 * What an automation does is code, so there is nothing to edit here. Both
 * controls go through database functions that check the owner themselves.
 */

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AutomationView } from "@koliseum/core";
import { createClient } from "@/lib/supabase/client.ts";
import type { AutomationsData } from "@/lib/shapes.ts";
import { runAutomation, setAutomationEnabled } from "@/app/actions.ts";
import { RUN_STATUS_LABEL, RunStatusDot, sinceWords } from "./bits.tsx";

const RECHECK_MS = 3_000;
const HEADINGS = ["On", "Automation", "Trigger", "Gate", "Last run", "Track record", ""];

export function Automations({ data, now }: { data: AutomationsData; now: string }) {
  const router = useRouter();
  const at = useMemo(() => new Date(now), [now]);
  const { views, runsLastDay } = data;

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("koliseum-automations")
      .on("postgres_changes", { event: "*", schema: "public", table: "automations" },
        () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "runs" },
        () => router.refresh())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [router]);

  // The live update can be missed while the connection above is still opening,
  // so a run in progress is also looked up until it has finished.
  const running = views.some((v) => v.lastRun?.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [running, router]);

  return (
    <div className="flex min-h-screen flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header>
        <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Automations</h1>
        <p className="mt-1 mb-0 text-[13px] text-muted">
          {views.length} automation{views.length === 1 ? "" : "s"}
          {" · "}{runsLastDay} run{runsLastDay === 1 ? "" : "s"} in the last 24h
          {" · every run is logged"}
        </p>
      </header>

      {/* A table when there is room for one. Stacked when not, with the last run under the name. */}
      <section aria-label="Automations" className="@container relative rounded-[14px] border border-line bg-card px-3 py-2">
        {views.length === 0 ? (
          <p className="m-0 px-3 py-4 text-[13px] text-muted">No automations yet.</p>
        ) : (
          <table className="block w-full border-collapse text-[13px] @4xl:table">
            <thead className="hidden @4xl:table-header-group">
              <tr>
                {HEADINGS.map((h) => (
                  <th key={h} scope="col" className="border-b border-line-strong px-3 py-2.5 text-left text-[12px] font-medium text-faint">
                    {h || <span className="sr-only">Run now</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block @4xl:table-row-group">
              {views.map((view) => <Row key={view.automation.id} view={view} at={at} />)}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

const CELL = "@4xl:px-3 @4xl:py-3.5";
/** On its own line below the name, when stacked. */
const UNDER = "col-span-2 col-start-2 @4xl:table-cell";

function Row({ view, at }: { view: AutomationView; at: Date }) {
  const { automation, lastRun } = view;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (work: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null);
    start(async () => {
      const res = await work();
      if (!res.ok) setError(res.error ?? "That did not work.");
    });
  };
  const running = lastRun?.status === "running";

  return (
    <tr className="grid grid-cols-[auto_1fr_auto] gap-x-3 border-b border-line py-3 align-top last:border-b-0 @4xl:table-row @4xl:py-0">
      <td className={CELL}>
        <button
          type="button"
          role="switch"
          aria-checked={automation.enabled}
          aria-label={automation.name}
          disabled={pending}
          onClick={() => act(() => setAutomationEnabled(automation.id, !automation.enabled))}
          className={`flex h-5 w-9 items-center rounded-full p-0.5 disabled:opacity-50 ${
            automation.enabled ? "justify-end bg-good" : "justify-start bg-line-strong"
          }`}
        >
          <span className="size-4 rounded-full bg-ink" aria-hidden="true" />
        </button>
      </td>
      <th scope="row" className={`${CELL} text-left font-normal`}>
        <span className="block font-semibold">{automation.name}</span>
        <span className="block text-[12px] text-muted">{view.description}</span>
        {error ? <span role="alert" className="block text-[12px] text-bad">{error}</span> : null}
      </th>
      <td className={`${CELL} ${UNDER} order-3 text-muted @4xl:text-ink`}>{view.trigger}</td>
      <td className={`${CELL} ${UNDER} order-4 ${automation.gate === "none" ? "hidden text-muted @4xl:table-cell" : "text-warn"}`}>{view.gate}</td>
      <td className={`${CELL} ${UNDER} order-2 py-2 @4xl:max-w-[260px]`}>
        {lastRun ? (
          <span className="flex gap-2">
            <RunStatusDot status={lastRun.status} />
            <span className="min-w-0">
              {running ? "Running" : `${RUN_STATUS_LABEL[lastRun.status]} · ${sinceWords(lastRun.startedAt, at)}`}
              {lastRun.summary ? (
                <span className={`block text-[12px] ${lastRun.status === "failed" ? "text-bad" : "text-muted"}`}>
                  {lastRun.summary}
                </span>
              ) : null}
            </span>
          </span>
        ) : <span className="text-faint">Never run</span>}
      </td>
      <td className={`${CELL} ${UNDER} order-5`}>
        {view.record ?? <span className="text-faint">no runs yet</span>}
        {automation.enabled && view.probation ? (
          <span className="block text-[12px] text-warn">probation</span>
        ) : null}
      </td>
      <td className={`${CELL} order-1 text-right @4xl:order-none`}>
        <button
          type="button"
          disabled={pending || running}
          onClick={() => act(() => runAutomation(automation.id))}
          className="rounded-[8px] border border-line-strong bg-transparent px-3 py-1.5 text-[12px] whitespace-nowrap text-ink disabled:opacity-50"
        >
          Run now
        </button>
      </td>
    </tr>
  );
}
