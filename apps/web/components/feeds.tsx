"use client";

/** The Live activity and Agent runs cards: a few at a time, with their own pages behind the title. */

import Link from "next/link";
import { useState } from "react";
import type { RunView, StoredEvent } from "@koliseum/core";
import { EVENTS_SHOWN, RUNS_SHOWN } from "@/lib/shapes.ts";
import { EventList, Panel, QUIET, RunList } from "./bits.tsx";

/** Goes through what is loaded; past the end, the full page takes over. */
function usePager<T>(items: T[], size: number, all: string) {
  const [asked, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const page = Math.min(asked, last);
  const pager = items.length > size ? (
    <div className="mt-auto flex items-center gap-2 pt-3">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className={QUIET}>Back</button>
      {page < last
        ? <button type="button" onClick={() => setPage(page + 1)} className={QUIET}>Next</button>
        : <Link href={all} className="px-2 py-2 text-[13px]">See all</Link>}
      <span aria-live="polite" className="ml-auto text-[12px] text-faint">{page * size + 1}–{Math.min(items.length, (page + 1) * size)}</span>
    </div>
  ) : null;
  return { shown: items.slice(page * size, (page + 1) * size), pager };
}

/** Side by side on Home both cards are the same size, whatever is in them. */
const BESIDE = "pearl min-w-0 lg:h-[530px]";
const LIST = "min-h-0 overflow-y-auto";

export function ActivityCard({ events, project, now, beside = false }: { events: StoredEvent[]; project?: string; now: string; beside?: boolean }) {
  const href = project ? `/activity?project=${project}` : "/activity";
  const { shown, pager } = usePager(events, EVENTS_SHOWN, href);
  return (
    <Panel title="Live activity" href={href} className={beside ? BESIDE : ""}>
      <div className={LIST}><EventList events={shown.map((event) => ({ event }))} now={new Date(now)} short={beside} /></div>
      {pager}
    </Panel>
  );
}

export function RunsCard({ runs, project, automationNames, now, beside = false }: {
  runs: RunView[]; project?: string; automationNames?: Record<string, string>; now: string; beside?: boolean;
}) {
  const href = project ? `/runs?project=${project}` : "/runs";
  const { shown, pager } = usePager(runs, RUNS_SHOWN, href);
  const stale = runs.filter(({ run }) => run.status === "stale").length;
  return (
    <Panel
      title="Agent runs" href={href} tone={stale > 0 ? "warn" : "plain"} className={beside ? BESIDE : ""}
      action={stale > 0 ? <span className="text-[12px] text-warn">{stale} stale</span> : null}
    >
      <div className={LIST}>
        <RunList runs={shown} automationNames={automationNames} now={new Date(now)} showProject={!project} short={beside} />
      </div>
      {pager}
    </Panel>
  );
}
