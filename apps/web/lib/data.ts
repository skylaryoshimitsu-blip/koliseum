/**
 * Everything the Home screen reads, in one round of queries.
 *
 * All of it goes through row level security as the signed-in owner: an
 * unauthenticated request gets empty arrays rather than an error, which is why
 * the page checks the session before calling any of this.
 */

import { cache } from "react";
import {
  automationViews, manilaDayStart, NEW_WARNING_DAYS, readWorkReport, recentRuns, reportPdf, reportTitle, toApproval, toAutomation, toConnection, toDatabaseWarning, toProject, toResource, toRun, toStoredEvent, toSyncState,
  type AgentRow, type ApprovalRow, type AutomationRow, type AutomationStatsRow, type ConnectionRow, type DatabaseWarningRow, type ProjectRow,
  type ResourceRow,
  type EventRow, type RunRow, type SyncStateRow,
  type RunView, type ScheduledAgent,
  type ChatCardRow, type ChatFilter, type ChatListRow, type ChatModelRow, type ChatSpecRow, type ClaudeAgentRow, type ConversationRow, type MessageFileRow, type MessageRow, type ModelProviderRow, type AlertRow, type NoticeKind, type NoticeRow, type ReportRow, type ResearchRow, type TaskAgentRow, type WebSwitch,
} from "@koliseum/core";
import { createClient } from "./supabase/server.ts";
import {
  AGENT_TASK_DAYS, EVENT_WINDOW, PAGE_SIZE, PROJECT_EVENTS, RUNS_WINDOW,
  type AgentsData, type ApprovalView, type AutomationsData, type ChatData, OpenChat, type HomeData, type ProjectDetail, type SettingsData,
  type EventView, type PageOf, type PushDeviceRow, type RunKind, type UnfinishedProject,
} from "./shapes.ts";
import type { Connection, Project, Resource, StoredEvent, SyncState } from "@koliseum/core";

export type { HomeData, ProjectDetail } from "./shapes.ts";


/** With what only the web app needs to know. */
const readProject = (row: unknown): Project => ({
  ...toProject(row as ProjectRow), hidden: (row as { hidden?: boolean }).hidden ?? false,
});

const CLAUDE_AGENT = "key, name, task_id, schedule, next_due_at, state, summary, session_id, reported_at, handled_at";

export async function loadHome(): Promise<HomeData> {
  const supabase = await createClient();

  const [projects, resources, events, connections, syncStates, settings, runs, approvals, automations, briefs, warnings, agents, schedule, tasks, chatSpend, agentSpend, periodSpend, specAgents, claudeAgents] =
    await Promise.all([
      supabase.from("projects").select("*"),
      supabase.from("resources").select("*").eq("archived", false),
      supabase
        .from("events")
        .select("*")
        .order("occurred_at", { ascending: false })
        .limit(EVENT_WINDOW),
      supabase.from("connections").select("*"),
      supabase.from("sync_state").select("*"),
      supabase.from("settings").select("key,value"),
      supabase
        .from("runs")
        .select("*")
        .order("started_at", { ascending: false })
        .limit(RUNS_WINDOW),
      // Pending gates, with the repo/branch of the run that raised each, or its task's project.
      supabase
        .from("approvals")
        .select("*, runs(repo, branch), tasks(agent_id, projects(name)), new_projects(id)")
        .eq("decision", "pending")
        .order("created_at", { ascending: false }),
      supabase.from("automations").select("id, name"),
      supabase
        .from("runs")
        .select("output, started_at, automations!inner(action)")
        .eq("automations.action", "morning.brief")
        .eq("status", "succeeded")
        .order("started_at", { ascending: false })
        .limit(1),
      supabase.from("database_warnings").select("*")
        .or(`new_at.gte.${new Date(Date.now() - NEW_WARNING_DAYS * 86_400_000).toISOString()},safe_at.not.is.null`),
      // Approved specs an agent can be started on, or is working on. Old ones drop off.
      supabase.from("task_agents").select("*")
        .in("task_status", ["open", "in_progress", "blocked"])
        .not("agent_repo", "is", null)
        .gte("changed_at", new Date(Date.now() - AGENT_TASK_DAYS * 86_400_000).toISOString())
        .order("changed_at", { ascending: false }),
      supabase.from("agent_list").select("id, name, project, paused, next_run_at, waiting_approval_id"),
      supabase.from("tasks").select("id, title, status, updated_at, projects(name), approvals(id)")
        .or(`status.eq.in_progress,and(status.eq.done,updated_at.gte.${manilaDayStart(new Date()).toISOString()})`),
      supabase.from("chat_spend_by_model").select("*").order("month_usd", { ascending: false }),
      supabase.from("agent_spend").select("*").maybeSingle(),
      supabase.from("spend_by_period").select("*").order("starts", { ascending: false }),
      supabase.from("spec_agents").select("approval_id, agent_repo"),
      supabase.from("claude_agents").select(CLAUDE_AGENT).in("state", ["waiting", "failed", "missed", "quiet"]).is("handled_at", null).order("name"),
    ]);

  const settingsMap: Record<string, unknown> = {};
  for (const row of (settings.data ?? []) as { key: string; value: unknown }[]) {
    settingsMap[row.key] = row.value;
  }

  const brief = ((briefs.data ?? []) as { output: string | null; started_at: string }[])[0];

  const month = agentSpend.data as { month_usd: number; sessions: number; priced: number } | null;
  const periods = (periodSpend.data as { period: string; starts: string; chats_usd: number; web_usd: number; agents_usd: number; research_usd: number }[] | null)
    ?.map((p) => ({ period: p.period, starts: p.starts, chats: Number(p.chats_usd), web: Number(p.web_usd), agents: Number(p.agents_usd), research: Number(p.research_usd) }));

  return {
    schedule: (schedule.data ?? []) as ScheduledAgent[],
    claudeAgents: (claudeAgents.data ?? []) as ClaudeAgentRow[],
    tasks: ((tasks.data ?? []) as unknown as {
      id: string; title: string; status: string; updated_at: string;
      projects: { name: string } | null; approvals: { id: string } | null;
    }[]).map(({ projects: of, approvals: spec, ...t }) => ({
      ...t, project: of?.name ?? null, approval_id: spec?.id ?? null,
    })),
    spend: month && chatSpend.data && periods ? {
      chat: (chatSpend.data as { model: string; month_usd: number }[])
        .map((r) => ({ model: r.model, usd: Number(r.month_usd) })),
      agents: { usd: Number(month.month_usd), sessions: month.sessions, priced: month.priced },
      weeks: periods.filter((p) => p.period === "week"),
      month: periods.find((p) => p.period === "month") ?? null,
    } : null,
    agents: (agents.data ?? []) as TaskAgentRow[],
    brief: brief?.output ? { output: brief.output, at: brief.started_at } : null,
    warnings: (warnings.data ?? []).map((r) => toDatabaseWarning(r as DatabaseWarningRow)),
    automationNames: Object.fromEntries(
      ((automations.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]),
    ),
    settings: settingsMap,
    projects: (projects.data ?? []).map((r) => readProject(r)),
    resources: (resources.data ?? []).map((r) => toResource(r as ResourceRow)),
    events: (events.data ?? []).map((r) => toStoredEvent(r as EventRow)),
    connections: (connections.data ?? []).map((r) => toConnection(r as ConnectionRow)),
    syncStates: (syncStates.data ?? []).map((r) => toSyncState(r as SyncStateRow)),
    runs: (runs.data ?? []).map((r) => toRun(r as RunRow)),
    approvals: (approvals.data ?? []).map((row): ApprovalView => {
      const { runs: run, tasks: task, new_projects: made, ...approvalRow } = row as ApprovalRow & {
        runs: { repo: string | null; branch: string | null } | null;
        tasks: { agent_id: string | null; projects: { name: string } | null } | null;
        new_projects: { id: string }[] | null;
      };
      return {
        approval: toApproval(approvalRow as ApprovalRow),
        repo: run?.repo ?? null,
        branch: run?.branch ?? null,
        project: task?.projects?.name ?? null,
        scheduled: Boolean(task?.agent_id || made?.length),
        agentRepo: (specAgents.data ?? []).find((s) => s.approval_id === approvalRow.id)?.agent_repo ?? null,
      };
    }),
  };
}


export async function loadProject(projectId: string): Promise<ProjectDetail> {
  const supabase = await createClient();

  const { data: projectRow } = await supabase
    .from("projects").select("*").eq("id", projectId).maybeSingle();

  const { data: resourceRows } = await supabase
    .from("resources").select("*").eq("project_id", projectId).eq("archived", false);

  const resources = (resourceRows ?? []).map((r) => toResource(r as ResourceRow));
  const ids = resources.map((r) => r.id);

  // Events reach a project through the resource they were recorded against.
  const { data: eventRows } = ids.length
    ? await supabase
        .from("events").select("*").in("resource_id", ids)
        .order("occurred_at", { ascending: false }).limit(PROJECT_EVENTS)
    : { data: [] as EventRow[] };

  // Runs reach a project the same way they do on Home: by repo. A GitHub
  // resource's name is "owner/repo", which is what a run records.
  const repoNames = resources
    .filter((r) => r.provider === "github")
    .map((r) => r.name);
  const { data: runRows } = repoNames.length
    ? await supabase
        .from("runs").select("*").in("repo", repoNames)
        .order("started_at", { ascending: false }).limit(RUNS_WINDOW)
    : { data: [] as RunRow[] };

  return {
    project: projectRow ? readProject(projectRow) : null,
    resources,
    events: (eventRows ?? []).map((r) => toStoredEvent(r as EventRow)),
    runs: (runRows ?? []).map((r) => toRun(r as RunRow)),
  };
}

/** What the project cards count from. */
export async function loadProjects(): Promise<{ resources: Resource[]; events: StoredEvent[] }> {
  const supabase = await createClient();
  const [resources, events] = await Promise.all([
    supabase.from("resources").select("*").eq("archived", false),
    supabase.from("events").select("*").order("occurred_at", { ascending: false }).limit(EVENT_WINDOW),
  ]);
  return {
    resources: (resources.data ?? []).map((r) => toResource(r as ResourceRow)),
    events: (events.data ?? []).map((r) => toStoredEvent(r as EventRow)),
  };
}

/** Projects by id, and the resources that lead to them. */
async function projectIndex(supabase: Awaited<ReturnType<typeof createClient>>) {
  const [projects, resources] = await Promise.all([
    supabase.from("projects").select("*").order("name"),
    supabase.from("resources").select("*").not("project_id", "is", null),
  ]);
  return {
    projects: (projects.data ?? []).map((r) => readProject(r)),
    resources: (resources.data ?? []).map((r) => toResource(r as ResourceRow)),
  };
}

/** The page asked for, or the last one when there are fewer. */
function pageOf(total: number, asked: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, asked), pages);
  return { page, pages, total, from: (page - 1) * PAGE_SIZE, to: page * PAGE_SIZE - 1 };
}

/** A row's id from an address, or null. */
export const rowId = (asked: unknown) => (typeof asked === "string" && /^[0-9a-f-]{36}$/.test(asked) ? asked : null);

/** All activity, newest first, of one project or every one. */
export async function loadActivity(project: string | null, asked: number): Promise<PageOf<EventView> & { projects: Project[]; project: Project | null }> {
  const supabase = await createClient();
  const { projects, resources } = await projectIndex(supabase);
  const picked = projects.find((p) => p.id === project) ?? null;
  // An event reaches its project through its resource; see projectCards.
  const own = resources.filter((r) => r.projectId === picked?.id).map((r) => r.id);
  const mine = picked ? `project_id.eq.${picked.id}${own.length ? `,resource_id.in.(${own})` : ""}` : null;

  const counting = supabase.from("events").select("id", { count: "exact", head: true });
  const { count, error } = await (mine ? counting.or(mine) : counting);
  if (error) throw new Error(`Could not count: ${error.message}`);
  const { from, to, ...at } = pageOf(count ?? 0, asked);
  const reading = supabase.from("events").select("*");
  const { data } = await (mine ? reading.or(mine) : reading)
    .order("occurred_at", { ascending: false }).order("id").range(from, to);

  const rows = (data ?? []).map((r) => toStoredEvent(r as EventRow)).map((event) => {
    const of = resources.find((r) => r.id === event.resourceId)?.projectId ?? event.projectId;
    return { event, project: projects.find((p) => p.id === of) ?? null };
  });
  return { rows, ...at, projects, project: picked };
}

/** All runs, newest first, of one project or every one, and of one kind or both. */
export async function loadRuns(project: string | null, kind: RunKind | null, asked: number, open: string | null = null): Promise<PageOf<RunView> & { projects: Project[]; project: Project | null; automationNames: Record<string, string> }> {
  const supabase = await createClient();
  const [{ projects, resources }, automations] = await Promise.all([
    projectIndex(supabase), supabase.from("automations").select("id, name"),
  ]);
  const picked = projects.find((p) => p.id === project) ?? null;
  const repos = resources.filter((r) => r.projectId === picked?.id && r.provider === "github").map((r) => `"${r.name}"`);
  // An automation has no repo; its run carries the project itself.
  const mine = picked ? `and(repo.is.null,project_id.eq.${picked.id})${repos.length ? `,repo.in.(${repos})` : ""}` : null;
  const kinds = kind ? [kind] : ["agent_session", "automation"];

  const counting = supabase.from("runs").select("id", { count: "exact", head: true }).in("kind", kinds);
  const { count, error } = await (mine ? counting.or(mine) : counting);
  if (error) throw new Error(`Could not count: ${error.message}`);
  const { from, to, ...at } = pageOf(count ?? 0, asked);
  const reading = supabase.from("runs").select("*").in("kind", kinds);
  const { data } = await (mine ? reading.or(mine) : reading)
    .order("started_at", { ascending: false }).order("id").range(from, to);
  const rows = (data ?? []) as RunRow[];
  // The one an alert is about comes along, also when it is no longer on this page.
  if (open && !rows.some((r) => r.id === open)) {
    const { data: extra } = await supabase.from("runs").select("*").eq("id", open).maybeSingle();
    if (extra) rows.push(extra as RunRow);
  }

  return {
    rows: recentRuns(rows.map(toRun), resources, projects, rows.length),
    ...at, projects, project: picked,
    automationNames: Object.fromEntries(((automations.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name])),
  };
}

/** Every report, newest first, of one project or all of them. */
export async function loadReports(project: string | null, asked: number, open: string | null = null): Promise<PageOf<ReportRow> & { projects: Project[]; project: Project | null }> {
  const supabase = await createClient();
  const { projects } = await projectIndex(supabase);
  const picked = projects.find((p) => p.id === project) ?? null;
  const counting = supabase.from("reports").select("id", { count: "exact", head: true });
  const { count, error } = await (picked ? counting.contains("project_ids", [picked.id]) : counting);
  if (error) throw new Error(`Could not count: ${error.message}`);
  const { from, to, ...at } = pageOf(count ?? 0, asked);
  const reading = supabase.from("reports").select("*");
  const { data } = await (picked ? reading.contains("project_ids", [picked.id]) : reading)
    .order("at", { ascending: false }).order("id").range(from, to);
  const rows = (data ?? []) as ReportRow[];
  // The one an alert is about comes along, also when it is no longer on this page.
  if (open && !rows.some((r) => r.id === open)) {
    const { data: asked } = await supabase.from("reports").select("*").eq("id", open).maybeSingle();
    if (asked) rows.unshift(asked as ReportRow);
  }
  return { rows, ...at, projects, project: picked };
}

/** A report's PDF, or null when it has none. */
export async function loadReportPdf(id: string): Promise<{ name: string; bytes: Uint8Array } | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("reports").select("*").eq("id", id).eq("has_pdf", true).maybeSingle();
  if (!data) return null;
  const report = data as ReportRow;
  const day = new Date(report.at).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const name = `${reportTitle(report).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${day}.pdf`;
  if (report.kind === "work.report") {
    const { title, subtitle, sections } = readWorkReport(report);
    return { name, bytes: await reportPdf(title, subtitle, sections) };
  }
  const { data: notice } = await supabase.from("notices").select("pdf").eq("id", id).maybeSingle();
  return notice?.pdf ? { name, bytes: Buffer.from(String(notice.pdf), "base64") } : null;
}

/** What sessions posted, newest first. Reports have their own page. */
export async function loadLog(project: string | null, asked: number, open: string | null = null): Promise<PageOf<NoticeRow & { project: string | null }> & { projects: Project[]; project: Project | null }> {
  const supabase = await createClient();
  const { projects, resources } = await projectIndex(supabase);
  const picked = projects.find((p) => p.id === project) ?? null;
  const repos = resources.filter((r) => r.provider === "github");
  const mine = repos.filter((r) => r.projectId === picked?.id).map((r) => r.name);
  const counting = supabase.from("notices").select("id", { count: "exact", head: true }).neq("kind", "reports");
  const { count, error } = await (picked ? counting.in("repo", mine) : counting);
  if (error) throw new Error(`Could not count: ${error.message}`);
  const { from, to, ...at } = pageOf(count ?? 0, asked);
  const reading = supabase.from("notices").select("id, kind, repo, body, at").neq("kind", "reports");
  const { data } = await (picked ? reading.in("repo", mine) : reading)
    .order("at", { ascending: false }).order("id").range(from, to);
  const rows = (data ?? []) as NoticeRow[];
  if (open && !rows.some((n) => n.id === open)) {
    const { data: extra } = await supabase.from("notices").select("id, kind, repo, body, at").eq("id", open).maybeSingle();
    if (extra) rows.push(extra as NoticeRow);
  }
  const named = (repo: string | null) => {
    const id = repos.find((r) => r.name === repo)?.projectId;
    return projects.find((p) => p.id === id)?.name ?? repo?.split("/").at(-1) ?? null;
  };
  return { rows: rows.map((n) => ({ ...n, project: named(n.repo) })), ...at, projects, project: picked };
}

export async function loadAlerts(asked: number): Promise<PageOf<AlertRow>> {
  const supabase = await createClient();
  const { count, error } = await supabase.from("alerts").select("id", { count: "exact", head: true });
  if (error) throw new Error(`Could not count: ${error.message}`);
  const { from, to, ...at } = pageOf(count ?? 0, asked);
  const { data } = await supabase.from("alerts").select("id, kind, title, body, at, read_at")
    .order("at", { ascending: false }).order("id").range(from, to);
  return { rows: (data ?? []) as AlertRow[], ...at };
}

/** Whether Koliseum made a database for this task's project. */
export async function hasDatabase(approval: string): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("task_database", { approval });
  return Boolean(data);
}

/** One task by the approval of its spec, or null. */
export async function loadTask(approval: string): Promise<TaskAgentRow | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("task_agents").select("*").eq("approval_id", approval).maybeSingle();
  return data as TaskAgentRow | null;
}

export async function loadAutomations(now: Date): Promise<AutomationsData> {
  const supabase = await createClient();
  const [automations, stats] = await Promise.all([
    supabase.from("automations").select("*, runs(*)")
      .order("created_at")
      .order("started_at", { referencedTable: "runs", ascending: false })
      .limit(1, { referencedTable: "runs" }),
    supabase.from("automation_stats").select("*"),
  ]);
  const rows = (automations.data ?? []) as (AutomationRow & { runs: RunRow[] })[];
  const statRows = (stats.data ?? []) as AutomationStatsRow[];
  return {
    views: automationViews(
      rows.map(toAutomation), statRows, rows.flatMap((r) => r.runs.map(toRun)), now,
    ),
    runsLastDay: statRows.reduce((sum, s) => sum + s.last_day, 0),
  };
}

/** Every agent with its latest job, and the projects a new one can have. */
export async function loadAgents(): Promise<AgentsData> {
  const supabase = await createClient();
  const [agents, projects, hidden, setups, claude] = await Promise.all([
    supabase.from("agent_list").select("*").order("created_at"),
    supabase.rpc("agent_projects"),
    supabase.from("projects").select("id").eq("hidden", true),
    supabase.from("agent_setups").select("id, name, key").order("created_at"),
    supabase.from("claude_agents").select(CLAUDE_AGENT).order("name"),
  ]);
  const rows = (agents.data ?? []) as AgentRow[];
  const ids = rows.flatMap((r) => r.last_approval_id ?? []);
  const { data } = ids.length ? await supabase.from("task_agents").select("*").in("approval_id", ids) : { data: [] };
  const jobs = (data ?? []) as TaskAgentRow[];
  return {
    agents: rows.map((r) => ({ ...r, last: jobs.find((j) => j.approval_id === r.last_approval_id) ?? null })),
    // A hidden one is only offered where an agent already works on it.
    projects: ((projects.data ?? []) as AgentsData["projects"]).filter((p) =>
      !hidden.data?.some((h) => h.id === p.id) || rows.some((r) => r.project_id === p.id)),
    setups: (setups.data ?? []) as AgentsData["setups"],
    claude: (claude.data ?? []) as ClaudeAgentRow[],
  };
}

export async function loadSettings(): Promise<SettingsData> {
  const supabase = await createClient();
  const [settings, models, providers, spend, devices] = await Promise.all([
    supabase.from("settings").select("key,value").in("key", ["chat_monthly_cap_usd", "chat_default_model", "owner_name", "discord_off", "alerts_off"]),
    supabase.from("chat_models").select("*").order("sort"),
    supabase.from("model_providers").select("*").order("created_at").order("id"),
    supabase.from("chat_spend").select("month_usd").maybeSingle(),
    supabase.from("push_devices").select("id, endpoint, label, created_at").order("created_at"),
  ]);
  const values = Object.fromEntries(
    ((settings.data ?? []) as { key: string; value: unknown }[]).map((s) => [s.key, s.value]),
  );
  return {
    chat: settings.data && models.data && providers.data && spend.data ? {
      capUsd: Number(values["chat_monthly_cap_usd"]),
      spentUsd: Number((spend.data as { month_usd: number }).month_usd),
      defaultModel: String(values["chat_default_model"]),
      models: models.data as ChatModelRow[],
      providers: providers.data as ModelProviderRow[],
    } : null,
    name: settings.data ? String(values["owner_name"] ?? "") : null,
    off: settings.data ? {
      koliseum: (values["alerts_off"] ?? []) as NoticeKind[], discord: (values["discord_off"] ?? []) as NoticeKind[],
    } : null,
    devices: devices.data as PushDeviceRow[] | null,
  };
}

/** The new project that stopped halfway, if there is one. */
export async function loadUnfinishedProject(): Promise<UnfinishedProject | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("new_projects").select("name, kind, about, with_database, error")
    .in("state", ["creating", "stopped"]).order("tried_at", { ascending: false }).limit(1);
  return (data?.[0] ?? null) as UnfinishedProject | null;
}

export interface ShellData {
  projects: Project[];
  connections: Connection[];
  syncStates: SyncState[];
}

/** The small slice the navigation rail needs, for pages that don't load Home. */
export async function loadShell(): Promise<ShellData> {
  const supabase = await createClient();
  const [projects, connections, syncStates] = await Promise.all([
    supabase.from("projects").select("*"),
    supabase.from("connections").select("*"),
    supabase.from("sync_state").select("*"),
  ]);
  return {
    projects: (projects.data ?? []).map((r) => readProject(r)),
    connections: (connections.data ?? []).map((r) => toConnection(r as ConnectionRow)),
    syncStates: (syncStates.data ?? []).map((r) => toSyncState(r as SyncStateRow)),
  };
}

/** Supabase returns at most 1,000 rows a request, and imported chats can be longer. */
async function loadMessages(supabase: Awaited<ReturnType<typeof createClient>>, id: string): Promise<MessageRow[]> {
  const page = 1000;
  const rows: MessageRow[] = [];
  for (;;) {
    const { data } = await supabase.from("messages").select("*").eq("conversation_id", id).order("seq")
      .range(rows.length, rows.length + page - 1);
    rows.push(...((data ?? []) as MessageRow[]));
    if (!data || data.length < page) return rows;
  }
}

/** Every chat for the menu, newest first: search_chats stops at 200, which would leave folders short. */
async function loadChatRows(supabase: Awaited<ReturnType<typeof createClient>>): Promise<ChatListRow[]> {
  const page = 1000;
  const rows: ChatListRow[] = [];
  for (;;) {
    const { data } = await supabase.from("conversations")
      .select("id, title, source, model_id, project_id, chat_project_id, tags, updated_at")
      .order("updated_at", { ascending: false }).order("id")
      .range(rows.length, rows.length + page - 1);
    rows.push(...(data ?? []).map((row) => ({ ...row, snippet: null }) as ChatListRow));
    if (!data || data.length < page) return rows;
  }
}

/** The Chat screen, with one conversation open or none. */
export async function loadChat(id: string | null, filter: ChatFilter): Promise<ChatData> {
  const supabase = await createClient();
  const [conversations, chatProjects, open] = await Promise.all([
    filter.query
      ? supabase.rpc("search_chats", { query: filter.query }).then(({ data }) => (data ?? []) as ChatListRow[])
      : loadChatRows(supabase),
    supabase.from("chat_projects").select("id, name").order("name"),
    loadOpenChat(id),
  ]);
  return {
    ...open,
    conversations,
    filter,
    chatProjects: (chatProjects.data ?? []) as { id: string; name: string }[],
  };
}

const RESEARCH = "id, action_id, conversation_id, title, brief, model, limit_usd, state, cut_short, stop_asked, searches, pages, lately, cost_usd, message_id, error, created_at, ended_at";

/** A finished piece of research and its report. */
export const loadResearch = cache(async (id: string): Promise<{ job: ResearchRow; report: string } | null> => {
  const supabase = await createClient();
  const { data } = await supabase.from("research_jobs").select(`${RESEARCH}, messages(content)`).eq("id", id).maybeSingle();
  const row = data as unknown as (ResearchRow & { messages: { content: string } | null }) | null;
  return row?.messages ? { job: row, report: row.messages.content } : null;
});

/** One conversation, or none for a new one, with what writing in it needs. */
export async function loadOpenChat(id: string | null): Promise<OpenChat> {
  const supabase = await createClient();
  const [open, messages, specs, cards, research, agents, files, models, providers, spend, settings, web] = await Promise.all([
    id ? supabase.from("conversations").select("*").eq("id", id).maybeSingle() : { data: null },
    id ? loadMessages(supabase, id) : [],
    id
      ? supabase.from("chat_specs").select("message_id, decision").eq("conversation_id", id).order("created_at", { ascending: false })
      : { data: [] },
    id ? supabase.from("chat_cards").select("*").eq("conversation_id", id).order("created_at") : { data: [] },
    id ? supabase.from("research_jobs").select(RESEARCH).eq("conversation_id", id) : { data: [] },
    id
      ? supabase.from("task_agents").select("*").eq("conversation_id", id).order("changed_at", { ascending: false })
      : { data: [] },
    id ? supabase.from("message_files").select("*").eq("conversation_id", id).order("position") : { data: [] },
    supabase.from("chat_models").select("*").order("sort"),
    supabase.from("model_providers").select("*").order("created_at").order("id"),
    supabase.from("chat_spend").select("month_usd").maybeSingle(),
    supabase.from("settings").select("key,value").in("key", ["chat_monthly_cap_usd", "chat_default_model"]),
    id ? supabase.rpc("chat_web", { conversation: id }) : { data: null },
  ]);
  const values = Object.fromEntries(
    ((settings.data ?? []) as { key: string; value: unknown }[]).map((s) => [s.key, s.value]),
  );
  const conversation = open.data as ConversationRow | null;
  const modelRows = (models.data ?? []) as ChatModelRow[];
  const usable = (modelId: unknown) => modelRows.find((m) => m.enabled && m.id === modelId)?.id;
  return {
    conversation,
    messages,
    specs: (specs.data ?? []) as ChatSpecRow[],
    cards: (cards.data ?? []) as ChatCardRow[],
    research: (research.data ?? []) as ResearchRow[],
    agents: (agents.data ?? []) as TaskAgentRow[],
    files: (files.data ?? []) as MessageFileRow[],
    models: modelRows,
    providers: (providers.data ?? []) as ModelProviderRow[],
    selectedModel: usable(conversation?.model_id) ?? usable(values["chat_default_model"]) ??
      modelRows.find((m) => m.enabled)?.id ?? "",
    web: (web.data as WebSwitch | null) ?? "off",
    spentUsd: Number((spend.data as { month_usd: number } | null)?.month_usd ?? 0),
    capUsd: Number(values["chat_monthly_cap_usd"] ?? 0),
  };
}
