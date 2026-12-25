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
  briefSections, connectionFlags, filterProjects, freshness, newWarnings, projectCards, recentRuns, search,
  unassignedByProvider, STALE_AFTER_MINUTES,
  type OwnerFilter, type RunView, type TaskAgentRow, type WarningGroup,
} from "@koliseum/core";
import { createClient } from "@/lib/supabase/client.ts";
import { FEED_SIZE, RUNS_LIMIT, type ApprovalView, type HomeData } from "@/lib/shapes.ts";
import { progressOf, TaskAgent, useAgentRecheck } from "./agent-work.tsx";
import { approveAgentJob, decideApproval } from "@/app/actions.ts";
import {
  HealthDot, Panel, PROVIDER_LABEL, RunList, SeverityDot,
  clockWords, sinceWords,
} from "./bits.tsx";
import { Lessons } from "./lessons.tsx";
import { Spend, Today } from "./today-spend.tsx";
import { UnassignedTray } from "./unassigned-tray.tsx";

const TIME_ZONE = "Asia/Manila";

export function Home({ data, now, email }: {
  data: HomeData;
  now: string;
  /** Shown by the sign-out control so it is clear which account is in use. */
  email: string | null;
}) {
  const router = useRouter();
  const at = useMemo(() => new Date(now), [now]);
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState<OwnerFilter>("all");
  const [client, setClient] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // The engine writes every five minutes; pick those writes up without a reload.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("koliseum-home")
      .on("postgres_changes", { event: "*", schema: "public", table: "events" },
        () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" },
        () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "runs" },
        () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "approvals" },
        () => router.refresh())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [router]);
  useAgentRecheck(data.agents.map(progressOf));

  const cards = useMemo(
    () => projectCards(data.projects, data.resources, data.events, at),
    [data, at],
  );
  const visible = useMemo(
    () => filterProjects(cards, owner, client),
    [cards, owner, client],
  );
  const groups = useMemo(() => unassignedByProvider(data.resources), [data.resources]);
  const flags = useMemo(() => connectionFlags(data.connections, at), [data.connections, at]);
  const alerts = useMemo(() => newWarnings(data.warnings, data.resources), [data.warnings, data.resources]);
  const fresh = useMemo(() => freshness(data.syncStates, at), [data.syncStates, at]);
  const runs = useMemo(
    () => recentRuns(data.runs, data.resources, data.projects, RUNS_LIMIT),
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

  const clients = useMemo(
    () => [...new Set(data.projects.map((p) => p.clientName).filter((c): c is string => !!c))].sort(),
    [data.projects],
  );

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
        email={email}
      />

      {hits ? (
        <SearchResults hits={hits} at={at} onClear={() => setQuery("")} />
      ) : (
        <>
          {alerts.length > 0 ? <NewWarnings alerts={alerts} at={at} /> : null}
          {data.brief ? <MorningBrief brief={data.brief} at={at} /> : null}
          <Lessons changed={data.events.find((e) => e.type.startsWith("pull_request."))?.id ?? null} />

          {groups.length > 0 ? (
            <UnassignedTray
              groups={groups}
              projects={data.projects}
              onChanged={refresh}
              busy={pending}
            />
          ) : null}

          <section aria-labelledby="projects-heading">
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <h2 id="projects-heading" className="m-0 text-[15px] font-semibold">
                Projects
              </h2>
              <Filters
                owner={owner} onOwner={setOwner}
                client={client} onClient={setClient} clients={clients}
              />
              <Link href="/projects/new" className="text-[13px] font-semibold sm:ml-auto">New project</Link>
            </div>

            {visible.length === 0 ? (
              <p className="m-0 rounded-[12px] border border-dashed border-line px-5 py-6 text-[13px] text-muted">
                {cards.length === 0
                  ? "No projects yet. Group something from the tray above to make one."
                  : "No projects match this filter."}
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {visible.map((card) => (
                  <Link
                    key={card.project.id}
                    href={`/projects/${card.project.id}`}
                    className={`flex flex-col gap-1.5 rounded-[12px] border bg-card p-3.5 text-ink ${
                      card.project.health === "failing"
                        ? "border-bad-line"
                        : card.project.health === "warning"
                          ? "border-warn-line"
                          : "border-line"
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{card.project.name}</span>
                      <HealthDot health={card.project.health} />
                    </span>
                    {card.project.healthReason ? (
                      <span className="text-[12px] text-muted">{card.project.healthReason}</span>
                    ) : null}
                    <span className="text-[12px] text-muted">
                      {card.lastDeployAt
                        ? `Deployed ${sinceWords(card.lastDeployAt, at)}`
                        : "No deploy seen"}
                      {" · "}
                      {card.openPullRequests} PR{card.openPullRequests === 1 ? "" : "s"} open
                      {card.pullRequestCountIsApproximate ? "*" : ""}
                      {" · "}
                      {card.resourceCount} resource{card.resourceCount === 1 ? "" : "s"}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <div className="grid gap-5 xl:grid-cols-[2fr_1fr]">
            <ActivityFeed events={data.events.slice(0, FEED_SIZE)} at={at} />
            <div className="flex flex-col gap-4">
              <ConnectionsStrip flags={flags} at={at} />
              <div id="waiting" className="scroll-mt-4"><WaitingOnYou approvals={data.approvals} agents={data.agents} at={at} /></div>
              <AgentRuns runs={runs} automationNames={data.automationNames} at={at} />
              <Today schedule={data.schedule} tasks={data.tasks} at={at} />
              <Spend spend={data.spend} cap={Number(data.settings["chat_monthly_cap_usd"]) || null} at={at} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Header({ displayName, at, query, onQuery, fresh, email }: {
  displayName: string | null;
  at: Date;
  query: string;
  onQuery: (v: string) => void;
  fresh: ReturnType<typeof freshness>;
  email: string | null;
}) {
  const date = at.toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", timeZone: TIME_ZONE,
  });
  const hour = Number(at.toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: TIME_ZONE }));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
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
      <div className="flex w-full items-center gap-2.5 sm:w-auto">
        <label htmlFor="q" className="sr-only">
          Search projects, resources and activity
        </label>
        <input
          id="q"
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search projects, resources, activity…"
          className="w-full rounded-[10px] border border-line-strong bg-card px-3.5 py-2.5 text-[13px] text-ink sm:w-[300px]"
        />
        <SignOut email={email} />
      </div>
    </header>
  );
}

function SignOut({ email }: { email: string | null }) {
  return (
    <form action="/auth/sign-out" method="post" className="flex items-center gap-2">
      {email ? (
        <span className="hidden text-[12px] text-faint lg:inline" title={email}>
          {email}
        </span>
      ) : null}
      <button
        type="submit"
        className="whitespace-nowrap rounded-[10px] border border-line-strong bg-transparent px-3 py-2.5 text-[13px] text-muted"
      >
        Sign out
      </button>
    </form>
  );
}

function Filters({ owner, onOwner, client, onClient, clients }: {
  owner: OwnerFilter;
  onOwner: (v: OwnerFilter) => void;
  client: string | null;
  onClient: (v: string | null) => void;
  clients: string[];
}) {
  const options: [OwnerFilter, string][] = [
    ["all", "All"], ["mine", "Mine"], ["clients", "Clients"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter projects" className="flex gap-1 rounded-[10px] border border-line p-1">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={owner === value}
            onClick={() => { onOwner(value); if (value !== "clients") onClient(null); }}
            className={`rounded-[7px] px-3 py-1.5 text-[12px] ${
              owner === value ? "bg-card-raised font-semibold text-ink" : "bg-transparent text-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {clients.length > 0 ? (
        <>
          <label htmlFor="client" className="sr-only">Client</label>
          <select
            id="client"
            value={client ?? ""}
            onChange={(e) => onClient(e.target.value === "" ? null : e.target.value)}
            className="rounded-[10px] border border-line-strong bg-field px-2.5 py-2 text-[12px] text-ink"
          >
            <option value="">All clients</option>
            {clients.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </>
      ) : null}
    </div>
  );
}

const GATE_LABEL: Record<ApprovalView["approval"]["gateType"], string> = {
  spec: "Spec",
  prod_merge: "Prod merge",
  prod_sql: "Prod SQL",
};

function WaitingOnYou({ approvals, agents, at }: { approvals: ApprovalView[]; agents: TaskAgentRow[]; at: Date }) {
  return (
    <Panel
      title="Waiting on you"
      action={approvals.length > 0
        ? <span className="text-[12px] text-faint">{approvals.length} pending</span>
        : null}
    >
      {approvals.length + agents.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">
          Nothing waiting. Gates the agent raises appear here to approve or reject.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {approvals.map((v) => <ApprovalCard key={v.approval.id} view={v} at={at} />)}
          {agents.map((t) => (
            <li key={t.approval_id} className="rounded-[10px] border border-line bg-card p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">
                  Approved spec
                </span>
                <Link href={`/tasks/${t.approval_id}`} className="text-[13px] font-medium">{t.title}</Link>
                <span className="ml-auto text-[11px] text-faint">{sinceWords(t.changed_at, at)}</span>
              </div>
              {t.project ? <p className="mt-1 mb-2 text-[11px] text-faint">{t.project}</p> : null}
              <TaskAgent task={t} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ApprovalCard({ view, at }: { view: ApprovalView; at: Date }) {
  const { approval, repo, branch, project, scheduled } = view;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const decide = (decision: "approved" | "rejected") => {
    setError(null);
    start(async () => {
      const res = scheduled && decision === "approved"
        ? await approveAgentJob(approval.id) : await decideApproval(approval.id, decision);
      if (!res.ok) setError(res.error ?? "Could not record the decision.");
    });
  };
  return (
    <li className="rounded-[10px] border border-line bg-card p-3">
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
          disabled={pending}
          onClick={() => decide("approved")}
          className="rounded-[7px] bg-good px-2.5 py-1 text-[12px] font-medium text-ground disabled:opacity-50"
        >
          {scheduled ? "Approve and start" : "Approve"}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => decide("rejected")}
          className="rounded-[7px] border border-line px-2.5 py-1 text-[12px] disabled:opacity-50"
        >
          Reject
        </button>
        {pending ? <span className="text-[11px] text-faint">saving…</span> : null}
        {error ? <span className="text-[11px] text-bad">{error}</span> : null}
      </div>
    </li>
  );
}

function NewWarnings({ alerts, at }: { alerts: WarningGroup[]; at: Date }) {
  return (
    <Panel title="New database warnings" tone="warn">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
        {alerts.map((a) => (
          <li key={a.url + a.title} className="flex flex-wrap items-baseline gap-x-2">
            <span className={a.critical ? "text-bad" : "text-warn"}>{a.critical ? "Critical" : "Warning"}</span>
            <span className="min-w-0 break-words">
              {a.database}: <a href={a.url} target="_blank" rel="noreferrer">{a.title}</a>
              {a.count > 1 ? ` (${a.count})` : ""}
            </span>
            <span className="ml-auto text-[12px] text-faint">{sinceWords(a.newAt, at)}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function MorningBrief({ brief, at }: { brief: NonNullable<HomeData["brief"]>; at: Date }) {
  return (
    <Panel
      title="Morning brief"
      action={<span className="text-[12px] text-faint">{sinceWords(brief.at, at)}</span>}
    >
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {briefSections(brief.output).map(({ heading, items }) => (
          <div key={heading} className="min-w-0">
            <h3 className="m-0 mb-1 text-[12px] font-medium text-faint">{heading}</h3>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
              {items.map((parts, i) => (
                <li key={i} className="break-words">
                  {parts.map(({ text, url }, j) => url
                    ? <a key={j} href={url} target="_blank" rel="noreferrer">{text}</a>
                    : <span key={j}>{text}</span>)}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function AgentRuns({ runs, automationNames, at }: {
  runs: RunView[];
  automationNames: Record<string, string>;
  at: Date;
}) {
  const stale = runs.filter(({ run }) => run.status === "stale").length;
  return (
    <Panel
      title="Agent runs"
      tone={stale > 0 ? "warn" : "plain"}
      action={stale > 0
        ? <span className="text-[12px] text-warn">{stale} stale</span>
        : <span className="text-[12px] text-faint">last {RUNS_LIMIT}</span>}
    >
      <RunList runs={runs} automationNames={automationNames} now={at} />
    </Panel>
  );
}

function ActivityFeed({ events, at }: { events: HomeData["events"]; at: Date }) {
  return (
    <Panel title="Live activity" action={<span className="text-[12px] text-faint">newest first</span>}>
      {events.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">Nothing recorded yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {events.map((e) => (
            <li key={e.externalId} className="flex gap-3 border-b border-line py-2.5 last:border-b-0">
              <span className="w-[52px] flex-none font-mono text-[12px] text-faint">
                {clockWords(e.occurredAt, TIME_ZONE)}
              </span>
              <SeverityDot severity={e.severity} />
              <span className="min-w-0 text-[13px]">
                {e.url ? (
                  <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a>
                ) : (
                  e.title
                )}
                <span className="ml-2 text-[11px] text-faint">{sinceWords(e.occurredAt, at)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ConnectionsStrip({ flags, at }: {
  flags: ReturnType<typeof connectionFlags>;
  at: Date;
}) {
  const anyProblem = flags.some((f) => !f.healthy || f.expiringSoon);
  return (
    <Panel title="Connections" tone={anyProblem ? "warn" : "plain"}>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {flags.map((f) => (
          <li key={f.connection.id} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className={f.healthy ? "text-good" : "text-warn"} aria-hidden="true">●</span>
            <span>{f.connection.label}</span>
            <span className={`text-[12px] ${f.healthy ? "text-faint" : "text-warn"}`}>
              {f.connection.status}
            </span>
            {f.expiringSoon ? (
              <span className="rounded-[6px] bg-warn/15 px-1.5 py-0.5 text-[11px] text-warn">
                {f.daysUntilExpiry !== null && f.daysUntilExpiry < 0
                  ? "token expired"
                  : `token expires in ${f.daysUntilExpiry} days`}
              </span>
            ) : null}
            <span className="ml-auto text-[11px] text-faint">
              {sinceWords(f.connection.lastOkAt, at)}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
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
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {hits.events.slice(0, 25).map((e) => (
                  <li key={e.externalId} className="flex gap-2">
                    <SeverityDot severity={e.severity} />
                    {e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> : <span>{e.title}</span>}
                    <span className="text-[11px] text-faint">{sinceWords(e.occurredAt, at)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
