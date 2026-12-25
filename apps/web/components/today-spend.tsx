/** Two cards on Home: what happens today, and what AI has cost this month. */

import Link from "next/link";
import { todayView, type ScheduledAgent, type TodayTask } from "@koliseum/core";
import type { AiSpend } from "@/lib/shapes.ts";
import { clockWords, Panel } from "./bits.tsx";

const TIME_ZONE = "Asia/Manila";
const FINISHED_SHOWN = 5;
const LATER = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

export function Today({ schedule, tasks, at }: { schedule: ScheduledAgent[]; tasks: TodayTask[]; at: Date }) {
  const { due, working, finished, next } = todayView(schedule, tasks, at);
  const quiet = due.length + working.length + finished.length === 0;
  return (
    <Panel title="Today">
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
    </Panel>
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

export function Spend({ spend, cap, at }: { spend: AiSpend | null; cap: number | null; at: Date }) {
  const month = at.toLocaleDateString("en-GB", { month: "long", timeZone: TIME_ZONE });
  if (!spend) {
    return <Panel title="AI spend"><p className="m-0 text-[13px] text-muted">Could not read this month&apos;s spend.</p></Panel>;
  }
  const chat = spend.chat.reduce((sum, m) => sum + m.usd, 0);
  const used = cap ? Math.min(100, (chat / cap) * 100) : 0;
  const { usd: agents, sessions, priced } = spend.agents;
  return (
    <Panel title="AI spend" action={<span className="text-[12px] text-faint">{month}</span>}>
      <div className="flex items-baseline justify-between gap-2 text-[13px]">
        <span>Chat</span>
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
    </Panel>
  );
}
