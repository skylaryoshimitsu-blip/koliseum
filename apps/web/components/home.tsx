"use client";

/**
 * The Home screen.
 *
 * Holds the interactive state (search, filters, grouping) and subscribes to
 * realtime so the page moves when the engine writes. What each section shows
 * is derived in @koliseum/core, which is where those rules are tested.
 */

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ACTIVE_DAYS, activeProjects, connectionFlags, eventsShown, freshness, newWarnings, projectCards, recentRuns, safeWarnings, search,
  unassignedByProvider, STALE_AFTER_MINUTES,
  type ClaudeAgentRow, type TaskAgentRow, type WarningGroup,
} from "@koliseum/core";
import { createClient } from "@/lib/supabase/client.ts";
import { RUNS_WINDOW, type ApprovalView, type HomeData } from "@/lib/shapes.ts";
import { progressOf, TaskAgent, useAgentRecheck, useSlowStart } from "./agent-work.tsx";
import { approveAgentJob, decideApproval, setWarningsSafe } from "@/app/actions.ts";
import { CLAUDE_STATE } from "./claude-agents.tsx";
import { EventList, Panel, PROVIDER_LABEL, sinceWords } from "./bits.tsx";
import { ActivityCard, RunsCard } from "./feeds.tsx";
import { MorningBrief, SideTabs } from "./side-tabs.tsx";
import { ProjectCards } from "./projects.tsx";
import { Lessons } from "./lessons.tsx";
import { Spend, Today } from "./today-spend.tsx";
import { UnassignedTray } from "./unassigned-tray.tsx";

const TIME_ZONE = "Asia/Manila";

export function Home({ data, now, signedInAt }: {
  data: HomeData;
  now: string;
  signedInAt: string | null;
}) {
  const router = useRouter();
  const at = useMemo(() => new Date(now), [now]);
  const [query, setQuery] = useState("");
  const [pending, startTransition] = useTransition();

  const look = useAgentRecheck(data.agents.map(progressOf));
  // The engine writes every five minutes; pick those writes up without a reload.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("koliseum-home")
      .on("postgres_changes", { event: "*", schema: "public", table: "events" },
        () => look())
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" },
        () => look())
      .on("postgres_changes", { event: "*", schema: "public", table: "runs" },
        () => look())
      .on("postgres_changes", { event: "*", schema: "public", table: "approvals" },
        () => look())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [look]);

  // A search still finds the hidden ones, and what waits on a decision always shows.
  const projects = useMemo(() => data.projects.filter((p) => !p.hidden), [data.projects]);
  const cards = useMemo(
    () => projectCards(projects, data.resources, data.events, at),
    [projects, data, at],
  );
  const events = useMemo(() => eventsShown(data.events, data.resources, data.projects), [data]);
  const active = useMemo(() => activeProjects(cards, at), [cards, at]);
  const groups = useMemo(() => unassignedByProvider(data.resources), [data.resources]);
  const broken = useMemo(() => connectionFlags(data.connections, at).filter((f) => !f.healthy && f.connection.status !== "pending"), [data.connections, at]);
  const alerts = useMemo(() => newWarnings(data.warnings, data.resources), [data.warnings, data.resources]);
  const safe = useMemo(() => safeWarnings(data.warnings, data.resources), [data.warnings, data.resources]);
  const fresh = useMemo(() => freshness(data.syncStates, at), [data.syncStates, at]);
  const runs = useMemo(
    () => recentRuns(data.runs, data.resources, data.projects, RUNS_WINDOW).filter((r) => !r.project?.hidden),
    [data.runs, data.resources, data.projects],
  );
  const hits = useMemo(
    () => search(query, data.projects, data.resources, data.events),
    [query, data],
  );
  // A name the owner has set. Never guessed from the email address, which
  // reads badly and is not theirs to assume.
  const displayName = useMemo(() => {
    const raw = data.settings["owner_name"];
    const name = typeof raw === "string" ? raw.trim() : "";
    return name.length > 0 ? name : null;
  }, [data.settings]);

  const refresh = useCallback(() => {
    startTransition(() => router.refresh());
  }, [router]);

  return (
    <div className="flex min-h-screen flex-col gap-6 px-5 py-6 sm:px-8 sm:py-7">
      <Header
        displayName={displayName}
        at={at}
        query={query}
        onQuery={setQuery}
        fresh={fresh}
        spend={<Spend spend={data.spend} cap={Number(data.settings["chat_monthly_cap_usd"]) || null} at={at} />}
      />

      {hits ? (
        <SearchResults hits={hits} at={at} onClear={() => setQuery("")} />
      ) : (
        <>
          <div id="waiting" className="scroll-mt-4"><WaitingOnYou approvals={data.approvals} agents={data.agents} claude={data.claudeAgents} alerts={alerts} safe={safe} at={at} /></div>
          {broken.length > 0 ? (
            <Panel title="Connections" tone="warn">
              <p className="m-0 text-[13px]">
                Not working: {broken.map((f) => f.connection.label).join(", ")}. <Link href="/settings">See what to do</Link>
              </p>
            </Panel>
          ) : null}
          <div id="lessons" className="scroll-mt-4 empty:hidden"><Lessons changed={data.events.find((e) => e.type.startsWith("pull_request."))?.id ?? null} /></div>

          {groups.length > 0 ? (
            <UnassignedTray
              groups={groups}
              projects={projects}
              onChanged={refresh}
              busy={pending}
            />
          ) : null}

          <section aria-labelledby="projects-heading">
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id="projects-heading" className="m-0 text-[15px] font-semibold">
                <Link href="/projects" className="text-ink">Projects <span aria-hidden="true" className="text-accent">›</span></Link>
              </h2>
              <span className="text-[12px] text-faint">worked on in the last {ACTIVE_DAYS} days</span>
              <Link href="/projects/new" className="ml-auto text-[13px] font-semibold">New project</Link>
            </div>
            {active.length > 0 ? <ProjectCards cards={active} at={at} /> : (
              <p className="m-0 rounded-[12px] border border-dashed border-line px-5 py-6 text-[13px] text-muted">
                {cards.length === 0
                  ? "No projects yet. Make one, or group something from the tray above."
                  : "No project was worked on lately."}
              </p>
            )}
            {cards.length > active.length ? <p className="mt-3 mb-0 text-[13px]"><Link href="/projects">All {cards.length} projects</Link></p> : null}
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <ActivityCard events={events} now={now} beside />
            <RunsCard runs={runs} automationNames={data.automationNames} now={now} beside />
          </div>
        </>
      )}
      <SideTabs>
        {data.brief ? <MorningBrief brief={data.brief} signedInAt={signedInAt} at={at} /> : null}
        <Today schedule={data.schedule} tasks={data.tasks} at={at} />
      </SideTabs>
    </div>
  );
}

function Header({ displayName, at, query, onQuery, fresh, spend }: {
  displayName: string | null;
  at: Date;
  query: string;
  onQuery: (v: string) => void;
  fresh: ReturnType<typeof freshness>;
  spend: React.ReactNode;
}) {
  const date = at.toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", timeZone: TIME_ZONE,
  });
  const hour = Number(at.toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: TIME_ZONE }));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    // Up to 1310px the boxes have a line of their own, so only the title keeps clear of the bell and account button.
    <header className="flex flex-wrap items-start justify-between gap-4 md:max-[1310px]:!pr-0">
      <div className="md:max-[1310px]:pr-[102px]">
        <p className="m-0 text-[13px] text-muted">{date}</p>
        <h1 className="mt-1 mb-0 text-[26px] font-bold tracking-[-0.01em]">
          {greeting}{displayName ? `, ${displayName}` : ""}
        </h1>
        <p className={`mt-1.5 mb-0 text-[12px] ${fresh.stale ? "text-warn" : "text-faint"}`}>
          {fresh.lastSyncedAt === null
            ? "No successful sync yet"
            : `Last sync ${sinceWords(fresh.lastSyncedAt, at)}`}
          {fresh.stale ? ` · older than ${STALE_AFTER_MINUTES} minutes` : ""}
        </p>
      </div>
      <div className="flex w-full flex-wrap items-center gap-2.5 min-[1311px]:w-auto min-[1311px]:justify-end">
        {spend}
        <label htmlFor="q" className="sr-only">
          Search projects, resources and activity
        </label>
        <input
          id="q"
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search projects, resources, activity…"
          className="min-w-0 flex-1 rounded-[10px] border border-blood bg-card px-3.5 py-2.5 text-[13px] text-ink sm:w-[260px] sm:flex-none"
        />
      </div>
    </header>
  );
}

const GATE_LABEL: Record<ApprovalView["approval"]["gateType"], string> = {
  spec: "Spec",
  prod_merge: "Prod merge",
  prod_sql: "Prod SQL",
};

function WaitingOnYou({ approvals, agents, claude, alerts, safe, at }: {
  approvals: ApprovalView[]; agents: TaskAgentRow[]; claude: ClaudeAgentRow[]; alerts: WarningGroup[]; safe: WarningGroup[]; at: Date;
}) {
  return (
    <Panel
      title="Waiting on you" className="pearl"
      action={approvals.length > 0
        ? <span className="text-[12px] text-faint">{approvals.length} pending</span>
        : null}
    >
      {approvals.length + agents.length + claude.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">
          Nothing waiting. Gates the agent raises appear here to approve or reject.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {approvals.map((v) => <ApprovalCard key={v.approval.id} view={v} at={at} />)}
          {claude.map((a) => (
            <li key={a.key} className="rounded-[10px] border border-line bg-card p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">Agent in Claude</span>
                <Link href={`/agents#at-claude-${a.key}`} className="text-[13px] font-medium text-ink">{a.name}</Link>
                <span className={`ml-auto text-[12px] ${CLAUDE_STATE[a.state].tone}`}>{CLAUDE_STATE[a.state].says}</span>
              </div>
              {a.summary ? <p className="mt-1.5 mb-0 text-[13px] [overflow-wrap:anywhere]">{a.summary}</p> : null}
            </li>
          ))}
          {agents.map((t) => (
            <li key={t.approval_id} className="rounded-[10px] border border-line bg-card p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">
                  Approved spec
                </span>
                <Link href={`/tasks/${t.approval_id}`} className="text-[13px] font-medium text-ink">{t.title}</Link>
                <span className="ml-auto text-[11px] text-faint">{sinceWords(t.changed_at, at)}</span>
              </div>
              {t.project ? <p className="mt-1 mb-2 text-[11px] text-faint">{t.project}</p> : null}
              <TaskAgent task={t} />
            </li>
          ))}
        </ul>
      )}
      {alerts.length + safe.length > 0 ? <Warnings alerts={alerts} safe={safe} at={at} /> : null}
    </Panel>
  );
}

function ApprovalCard({ view, at }: { view: ApprovalView; at: Date }) {
  const { approval, repo, branch, project, scheduled, agentRepo } = view;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const slow = useSlowStart();
  const decide = (decision: "approved" | "rejected") => {
    setError(null);
    start(async () => {
      const res = agentRepo && decision === "approved"
        ? await approveAgentJob(approval.id) : await decideApproval(approval.id, decision);
      if (!slow.is(res) && !res.ok) setError(res.error ?? "Could not record the decision.");
    });
  };
  return (
    <li id={`at-${approval.id}`} className="rounded-[10px] border border-line bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">
          {scheduled ? "Agent" : GATE_LABEL[approval.gateType]}
        </span>
        <span className="text-[13px] font-medium">{approval.title}</span>
        <span className="ml-auto text-[11px] text-faint">{sinceWords(approval.createdAt, at)}</span>
      </div>
      {approval.detail ? (
        <p className="mt-1 mb-0 max-h-72 overflow-y-auto whitespace-pre-line break-words text-[12px] text-muted">{approval.detail}</p>
      ) : null}
      {repo ? (
        <p className="mt-1 mb-0 text-[11px] text-faint">
          {repo}{branch ? ` · ${branch}` : ""}
        </p>
      ) : project ? <p className="mt-1 mb-0 text-[11px] text-faint">{project}</p> : null}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          disabled={pending || slow.waiting}
          onClick={() => decide("approved")}
          className="rounded-[7px] bg-good px-2.5 py-1 text-[12px] font-medium text-ground disabled:opacity-50"
        >
          {agentRepo ? "Approve and start" : "Approve"}
        </button>
        <button
          type="button"
          disabled={pending || slow.waiting}
          onClick={() => decide("rejected")}
          className="rounded-[7px] border border-line px-2.5 py-1 text-[12px] disabled:opacity-50"
        >
          Reject
        </button>
        {pending ? <span className="text-[11px] text-faint">saving…</span> : null}
        {pending ? null : slow.note}
        {error ? <span className="text-[11px] text-bad">{error}</span> : null}
      </div>
    </li>
  );
}

function Warnings({ alerts, safe, at }: { alerts: WarningGroup[]; safe: WarningGroup[]; at: Date }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const mark = (group: WarningGroup, safely: boolean) => {
    setError(null);
    start(async () => {
      const result = await setWarningsSafe(group.ids, safely).catch(() => ({ ok: false, error: undefined }));
      if (!result.ok) setError(result.error ?? "That did not go through. Try again.");
    });
  };
  const marked = safe.reduce((total, group) => total + group.count, 0);
  const row = (a: WarningGroup, safely: boolean) => (
    <li key={a.url + a.title} className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={a.critical ? "text-bad" : "text-warn"}>{a.critical ? "Critical" : "Warning"}</span>
      <span className="min-w-0 break-words">
        {a.database}: <a href={a.url} target="_blank" rel="noreferrer">{a.title}</a>
        {a.count > 1 ? ` (${a.count})` : ""}
      </span>
      <span className="ml-auto text-[12px] text-faint">{sinceWords(a.newAt, at)}</span>
      <button
        type="button"
        disabled={pending}
        onClick={() => mark(a, safely)}
        aria-label={`${safely ? "Mark as safe" : "Take back"}: ${a.database}, ${a.title}`}
        className="rounded-[7px] border border-line px-2.5 py-1 text-[12px] disabled:opacity-50"
      >
        {safely ? "Mark as safe" : "Take back"}
      </button>
    </li>
  );
  return (
    <div id="at-warnings" className="mt-4 border-t border-line pt-3">
      {alerts.length > 0 ? (
        <>
          <h3 className="m-0 mb-2 text-[13px] font-semibold text-warn">New database warnings</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">{alerts.map((a) => row(a, true))}</ul>
        </>
      ) : null}
      {marked > 0 ? (
        <details className={alerts.length > 0 ? "mt-3" : ""}>
          <summary className="cursor-pointer text-[12px] text-faint">
            {marked} database warning{marked === 1 ? "" : "s"} marked safe
          </summary>
          <ul className="mt-2 mb-0 flex list-none flex-col gap-2 p-0 text-[13px]">{safe.map((a) => row(a, false))}</ul>
        </details>
      ) : null}
      {error ? <p className="mt-2 mb-0 text-[12px] text-bad">{error}</p> : null}
    </div>
  );
}

function SearchResults({ hits, at, onClear }: {
  hits: NonNullable<ReturnType<typeof search>>;
  at: Date;
  onClear: () => void;
}) {
  return (
    <Panel
      title={`${hits.total} match${hits.total === 1 ? "" : "es"}`}
      action={
        <button type="button" onClick={onClear} className="bg-transparent text-[12px] text-muted underline-offset-4 hover:underline">
          Clear
        </button>
      }
    >
      {hits.total === 0 ? (
        <p className="m-0 text-[13px] text-muted">Nothing matched.</p>
      ) : (
        <div className="flex flex-col gap-4 text-[13px]">
          {hits.projects.length > 0 ? (
            <div>
              <h3 className="m-0 mb-1.5 text-[12px] text-faint uppercase tracking-[0.06em]">Projects</h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {hits.projects.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`}>{p.name}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {hits.resources.length > 0 ? (
            <div>
              <h3 className="m-0 mb-1.5 text-[12px] text-faint uppercase tracking-[0.06em]">Resources</h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {hits.resources.map((r) => (
                  <li key={r.id} className="flex gap-2">
                    <span className="text-faint">{PROVIDER_LABEL[r.provider]}</span>
                    {r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a> : <span>{r.name}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {hits.events.length > 0 ? (
            <div>
              <h3 className="m-0 mb-1.5 text-[12px] text-faint uppercase tracking-[0.06em]">Activity</h3>
              <EventList events={hits.events.slice(0, 25).map((event) => ({ event }))} now={at} />
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
