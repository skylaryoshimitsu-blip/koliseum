/** Small shared pieces, so colour and wording stay consistent across sections. */

import Link from "next/link";
import type { Health, Project, Provider, Run, RunStatus, RunView, Severity, StoredEvent } from "@koliseum/core";

export const HEALTH_COLOUR: Record<Health, string> = {
  healthy: "text-good",
  warning: "text-warn",
  failing: "text-bad",
};

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: "Healthy",
  warning: "Warning",
  failing: "Failing",
};

export const SEVERITY_COLOUR: Record<Severity, string> = {
  info: "text-accent",
  warning: "text-warn",
  critical: "text-bad",
};

export const PROVIDER_LABEL: Record<Provider, string> = {
  github: "GitHub",
  vercel: "Vercel",
  supabase: "Supabase",
};

/**
 * Status is never carried by colour alone: every dot sits beside its word, so
 * it reads the same to someone who cannot tell the hues apart.
 */
export function HealthDot({ health }: { health: Health }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${HEALTH_COLOUR[health]}`}>
      <span aria-hidden="true">●</span>
      {HEALTH_LABEL[health]}
    </span>
  );
}

export function SeverityDot({ severity }: { severity: Severity }) {
  return (
    <span
      className={`flex-none ${SEVERITY_COLOUR[severity]}`}
      title={severity}
      aria-label={severity}
      role="img"
    >
      ●
    </span>
  );
}

/** "4 minutes ago" and friends, from a fixed `now` so server and client agree. */
export function sinceWords(iso: string | null, now: Date): string {
  if (iso === null) return "never";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins === 1) return "1 minute ago";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours === 1) return "1 hour ago";
  if (hours < 24) return `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function clockWords(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone,
  });
}

const DATES: Record<string, Intl.DateTimeFormat> = {};
/** "25 Dec, 14:07" in Manila, with the year once it is another one. */
export function stampWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const year = (d: Date) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Manila", year: "numeric" });
  const other = year(at) !== year(now);
  const format = DATES[String(other)] ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    ...(other ? { year: "numeric" } : {}),
  });
  return format.format(at);
}

export function Panel({
  title, href, children, tone = "plain", action, className = "",
}: {
  title: string;
  /** Its own page, opened from the title. */
  href?: string;
  children: React.ReactNode;
  tone?: "plain" | "warn";
  action?: React.ReactNode;
  className?: string;
}) {
  const border = tone === "warn" ? "border-warn-line" : "border-line";
  return (
    <section className={`flex flex-col rounded-[14px] border ${border} bg-card px-5 py-4.5 ${className}`}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="m-0 text-[15px] font-semibold">
          {href ? <Link href={href} className="text-ink">{title} <span aria-hidden="true" className="text-accent">›</span></Link> : title}
        </h2>
        {action ? <div className="ml-auto">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  stale: "Stale",
};

const RUN_STATUS_TONE: Record<RunStatus, string> = {
  running: "bg-accent animate-pulse",
  succeeded: "bg-good",
  failed: "bg-bad",
  cancelled: "bg-faint",
  stale: "bg-warn",
};

/** A small status light for a run; the label travels with it for screen readers. */
export function RunStatusDot({ status }: { status: RunStatus }) {
  return (
    <span
      className={`mt-1.5 h-2 w-2 flex-none rounded-full ${RUN_STATUS_TONE[status]}`}
      role="img"
      aria-label={RUN_STATUS_LABEL[status]}
      title={RUN_STATUS_LABEL[status]}
    />
  );
}

function runName(run: Run, automationNames: Record<string, string>): string {
  if (run.kind === "automation") {
    return automationNames[run.automationId ?? ""] ?? "Deleted automation";
  }
  return run.repo ?? "unknown repo";
}

/**
 * A list of agent runs, newest first. Shared by Home (showProject, so each run
 * links to the project its repo is grouped into) and a project page (where the
 * project is already known, so the label is left off).
 */
export function RunList(
  { runs, now, automationNames = {}, showProject = true, short = false }: {
    runs: RunView[];
    now: Date;
    automationNames?: Record<string, string>;
    showProject?: boolean;
    /** Cuts long summaries off. */
    short?: boolean;
  },
) {
  if (runs.length === 0) {
    return (
      <p className="m-0 text-[13px] text-muted">
        No runs yet. They appear here as agent-kit sessions work in your repos.
      </p>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {runs.map(({ run, project }) => (
        <li key={run.id} id={`at-${run.id}`} className="flex gap-3 border-b border-line py-2.5 last:border-b-0">
          <RunStatusDot status={run.status} />
          <span className="min-w-0 flex-1 text-[13px]">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{runName(run, automationNames)}</span>
              {showProject && (project || run.kind === "agent_session")
                ? (project ? (
                    <Link href={`/projects/${project.id}`} className="text-[11px] text-accent">
                      {project.name}
                    </Link>
                  ) : (
                    <span className="text-[11px] text-faint">unfiled</span>
                  ))
                : null}
              <span className="text-[11px] text-faint">{stampWords(run.startedAt, now)} · {sinceWords(run.startedAt, now)}</span>
              {run.status === "stale" ? (
                <span className="text-[11px] text-warn">
                  Stale · last update {sinceWords(run.lastSeenAt, now)}
                </span>
              ) : null}
            </span>
            <span className="text-[12px] text-muted">
              {run.kind === "agent_session" ? (
                <>
                  {run.branch ? <span className="font-mono text-[11px]">{run.branch}</span> : null}
                  {run.branch ? " · " : ""}
                  {run.commits} commit{run.commits === 1 ? "" : "s"}
                  {" · "}
                  {run.pushes} push{run.pushes === 1 ? "" : "es"}
                  {run.pullRequests.length > 0
                    ? ` · ${run.pullRequests.length} PR${run.pullRequests.length === 1 ? "" : "s"}`
                    : ""}
                </>
              ) : null}
              {run.summary ? <span className={`whitespace-pre-line text-faint ${short ? "line-clamp-3" : "block"}`}>{run.summary}</span> : null}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Activity, newest first, with the project each belongs to where it is given. */
export function EventList({ events, now, short = false }: {
  events: { event: StoredEvent; project?: Project | null }[]; now: Date;
  /** One line each when there is room, cutting long titles off. */
  short?: boolean;
}) {
  if (events.length === 0) return <p className="m-0 text-[13px] text-muted">Nothing recorded yet.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {events.map(({ event: e, project }) => (
        <li key={e.externalId} className="flex gap-3 border-b border-line py-2.5 text-[13px] last:border-b-0">
          <SeverityDot severity={e.severity} />
          <span className="min-w-0 flex-1 gap-4 sm:flex sm:items-baseline">
            <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${short ? "line-clamp-2 sm:line-clamp-1" : "block"}`} title={short ? e.title : undefined}>
              {e.url ? <a href={e.url} target="_blank" rel="noreferrer" className="text-ink">{e.title}</a> : e.title}
            </span>
            <span className="flex-none text-[11px] text-faint">
              {stampWords(e.occurredAt, now)}{short ? "" : ` · ${sinceWords(e.occurredAt, now)}`}
              {project ? <> · <Link href={`/projects/${project.id}`}>{project.name}</Link></> : null}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The main button of a panel, and the ones beside it. */
export const SOLID = "rounded-[8px] border-0 bg-accent px-3.5 py-2 text-[13px] font-semibold text-ground disabled:opacity-50";
export const QUIET = "rounded-[8px] border border-line bg-transparent px-3.5 py-2 text-[13px] text-ink disabled:opacity-50";
export const FIELD = "rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[14px] text-ink";
