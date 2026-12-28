"use client";

/** On Home: what happens today, and what AI has cost this month. */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { todayView, type ScheduledAgent, type TodayTask } from "@koliseum/core";
import type { AiSpend, SpendPeriod } from "@/lib/shapes.ts";
import { clockWords } from "./bits.tsx";
import { SideTab } from "./side-tabs.tsx";

const TIME_ZONE = "Asia/Manila";
const FINISHED_SHOWN = 5;
const LATER = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

export function Today({ schedule, tasks, at }: { schedule: ScheduledAgent[]; tasks: TodayTask[]; at: Date }) {
  const { due, working, finished, next } = todayView(schedule, tasks, at);
  const quiet = due.length + working.length + finished.length === 0;
  return (
    <SideTab title="Today" count={due.length + working.length + finished.length}>
      {quiet ? <p className="m-0 text-[13px] text-muted">Nothing scheduled, in progress or finished today.</p> : null}
      <div className="flex flex-col gap-3">
        <Group title="Scheduled">
          {due.map((a) => (
            <Row key={a.id} href="/agents" title={a.name} project={a.project} when={clockWords(a.next_run_at!, TIME_ZONE)} />
          ))}
        </Group>
        <Group title="In progress">{working.map((t) => <Task key={t.id} task={t} />)}</Group>
        <Group title={finished.length > FINISHED_SHOWN ? `Finished (${finished.length})` : "Finished"}>
          {finished.slice(0, FINISHED_SHOWN).map((t) => <Task key={t.id} task={t} when={clockWords(t.updated_at, TIME_ZONE)} />)}
        </Group>
      </div>
      {next ? (
        <p className="mt-2.5 mb-0 text-[12px] text-faint">
          Next agent job: <Link href="/agents">{next.name}</Link>, {LATER.format(new Date(next.next_run_at!))}
        </p>
      ) : null}
    </SideTab>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <div>
      <h3 className="m-0 mb-1 text-[11px] font-normal uppercase tracking-[0.06em] text-faint">{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">{children}</ul>
    </div>
  );
}

function Task({ task, when }: { task: TodayTask; when?: string }) {
  return <Row href={task.approval_id ? `/tasks/${task.approval_id}` : null} title={task.title} project={task.project} when={when} />;
}

function Row({ href, title, project, when }: { href: string | null; title: string; project: string | null; when?: string }) {
  return (
    <li className="flex items-baseline gap-2">
      <span className="min-w-0 break-words">
        {href ? <Link href={href} className="text-ink">{title}</Link> : title}
        {project ? <span className="text-[12px] text-faint"> · {project}</span> : null}
      </span>
      {when ? <span className="ml-auto flex-none text-[12px] text-faint">{when}</span> : null}
    </li>
  );
}

const usd = (n: number) => (n > 0 && n < 0.01 ? "under $0.01" : `$${n.toFixed(2)}`);

const cell = (n: number) => (n === 0 ? "–" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);

/** "2026-12-28" as "Dec 28". */
const shortDay = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function ByWeek({ weeks, month, name }: { weeks: SpendPeriod[]; month: SpendPeriod | null; name: string }) {
  const row = (label: string, p: SpendPeriod) => (
    <>
      <th scope="row" className="py-1 pr-1 text-left font-normal">{label}</th>
      <td className="py-1 pl-1 text-right">{cell(p.chats)}</td>
      <td className="py-1 pl-1 text-right">{cell(p.web)}</td>
      <td className="py-1 pl-1 text-right">{cell(p.research)}</td>
      <td className="py-1 pl-1 text-right">{cell(p.agents)}</td>
      <td className="py-1 pl-1 text-right font-semibold text-ink">{cell(p.chats + p.web + p.research + p.agents)}</td>
    </>
  );
  return (
    <div className="mt-3 border-t border-line pt-3">
      <table className="w-full border-collapse text-[12px] text-muted tabular-nums">
        <caption className="pb-1 text-left text-[13px] text-ink">By week</caption>
        <thead>
          <tr className="text-faint">
            <th scope="col" className="pr-1 text-left font-normal">From</th>
            {["Chats", "Web", "Research", "Agents", "Total"].map((h) => (
              <th key={h} scope="col" className="pl-1 text-right font-normal">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{weeks.map((w) => <tr key={w.starts}>{row(shortDay(w.starts), w)}</tr>)}</tbody>
        {month ? <tfoot><tr className="border-t border-line">{row(name, month)}</tr></tfoot> : null}
      </table>
      <p className="mt-1 mb-0 text-[12px] text-faint">
        Weeks start on Monday and can run into another month. A session counts in the week it started.
      </p>
    </div>
  );
}

/** The month's spend in the top bar; a click opens what it is made of. */
export function Spend({ spend, cap, at }: { spend: AiSpend | null; cap: number | null; at: Date }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const frame = "flex w-full flex-wrap items-center gap-x-2 rounded-[10px] border border-blood bg-card px-3.5 py-2.5 text-[13px] sm:w-auto";
  if (!spend) return <p className={`${frame} m-0 text-muted`}>AI spend: could not read it</p>;
  const month = at.toLocaleDateString("en-GB", { month: "long", timeZone: TIME_ZONE });
  const chat = spend.chat.reduce((sum, m) => sum + m.usd, 0);
  const used = cap ? Math.min(100, (chat / cap) * 100) : 0;
  const { usd: agents, sessions, priced } = spend.agents;
  return (
    <div ref={box} className="relative w-full sm:w-auto">
      <button type="button" aria-expanded={open} aria-controls="spend" onClick={() => setOpen(!open)} className={`${frame} text-left text-ink hover:bg-card-raised`}>
        <span className="text-muted">AI spend</span>
        <span><span className={`font-semibold ${used >= 80 ? "text-warn" : ""}`}>{usd(chat)}</span>{cap !== null ? ` of $${cap}` : ""} chat</span>
        <span aria-hidden="true" className="text-faint">·</span>
        <span><span className="font-semibold">{usd(agents)}</span> sessions</span>
        <span aria-hidden="true" className="ml-auto text-faint">{open ? "▴" : "▾"}</span>
      </button>
      <div id="spend" hidden={!open} className="absolute top-full right-0 z-20 mt-2 w-full rounded-[12px] border border-line-strong bg-card p-4 shadow-xl sm:w-[340px]">
        <div className="flex items-baseline justify-between gap-2 text-[13px]">
          <span>Chat in {month}</span>
          <span><span className="font-semibold">{usd(chat)}</span>{cap !== null ? <span className="text-faint"> of ${cap}</span> : null}</span>
        </div>
        {cap ? (
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-card-raised" aria-hidden="true">
            <div className={`h-full rounded-full ${used >= 80 ? "bg-warn" : "bg-good"}`} style={{ width: `${used}%` }} />
          </div>
        ) : null}
        {spend.chat.length > 0 ? (
          <ul className="mt-2 mb-0 flex list-none flex-col gap-1 p-0 text-[12px] text-muted">
            {spend.chat.map((m) => (
              <li key={m.model} className="flex justify-between gap-2"><span>{m.model}</span><span>{usd(m.usd)}</span></li>
            ))}
          </ul>
        ) : null}
        <div className="mt-3 flex items-baseline justify-between gap-2 border-t border-line pt-3 text-[13px]">
          <span>Claude Code sessions</span>
          <span className="font-semibold">{usd(agents)}</span>
        </div>
        <p className="mt-1 mb-0 text-[12px] text-faint">
          {sessions === 0 ? "No sessions this month."
            : `${sessions} session${sessions === 1 ? "" : "s"} at Claude's list prices. This is usage, not a bill.`}
          {priced < sessions ? ` ${sessions - priced} without a cost.` : ""}
        </p>
        {spend.weeks.length > 0 ? <ByWeek weeks={spend.weeks} month={spend.month} name={month} /> : null}
      </div>
    </div>
  );
}
