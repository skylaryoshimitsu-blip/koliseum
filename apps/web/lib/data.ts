/**
 * Everything the Home screen reads, in one round of queries.
 *
 * All of it goes through row level security as the signed-in owner: an
 * unauthenticated request gets empty arrays rather than an error, which is why
 * the page checks the session before calling any of this.
 */

import {
  automationViews, manilaDayStart, NEW_WARNING_DAYS, toApproval, toAutomation, toConnection, toDatabaseWarning, toProject, toResource, toRun, toStoredEvent, toSyncState,
  type AgentRow, type ApprovalRow, type AutomationRow, type AutomationStatsRow, type ConnectionRow, type DatabaseWarningRow, type ProjectRow,
  type ResourceRow,
  type EventRow, type RunRow, type SyncStateRow,
  type ScheduledAgent,
  type ChatCardRow, type ChatFilter, type ChatListRow, type ChatModelRow, type ChatSpecRow, type ConversationRow, type MessageFileRow, type MessageRow, type ModelProviderRow, type TaskAgentRow,
} from "@koliseum/core";
import { createClient } from "./supabase/server.ts";
import {
  AGENT_TASK_DAYS, EVENT_WINDOW, FEED_SIZE, RUNS_LIMIT,
  type AgentsData, type ApprovalView, type AutomationsData, type ChatData, type HomeData, type ProjectDetail, type SettingsData,
  type UnfinishedProject,
} from "./shapes.ts";
import type { Connection, Project, SyncState } from "@koliseum/core";

export { FEED_SIZE } from "./shapes.ts";
export type { HomeData, ProjectDetail } from "./shapes.ts";


export async function loadHome(): Promise<HomeData> {
  const supabase = await createClient();

  const [projects, resources, events, connections, syncStates, settings, runs, approvals, automations, briefs, warnings, agents, schedule, tasks, chatSpend, agentSpend] =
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
        .limit(RUNS_LIMIT),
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
        .gte("new_at", new Date(Date.now() - NEW_WARNING_DAYS * 86_400_000).toISOString()),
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
    ]);

  const settingsMap: Record<string, unknown> = {};
  for (const row of (settings.data ?? []) as { key: string; value: unknown }[]) {
    settingsMap[row.key] = row.value;
  }

  const brief = ((briefs.data ?? []) as { output: string | null; started_at: string }[])[0];

  const month = agentSpend.data as { month_usd: number; sessions: number; priced: number } | null;

  return {
    schedule: (schedule.data ?? []) as ScheduledAgent[],
    tasks: ((tasks.data ?? []) as unknown as {
      id: string; title: string; status: string; updated_at: string;
      projects: { name: string } | null; approvals: { id: string } | null;
    }[]).map(({ projects: of, approvals: spec, ...t }) => ({
      ...t, project: of?.name ?? null, approval_id: spec?.id ?? null,
    })),
    spend: month && chatSpend.data ? {
      chat: (chatSpend.data as { model: string; month_usd: number }[])
        .map((r) => ({ model: r.model, usd: Number(r.month_usd) })),
      agents: { usd: Number(month.month_usd), sessions: month.sessions, priced: month.priced },
    } : null,
    agents: (agents.data ?? []) as TaskAgentRow[],
    brief: brief?.output ? { output: brief.output, at: brief.started_at } : null,
    warnings: (warnings.data ?? []).map((r) => toDatabaseWarning(r as DatabaseWarningRow)),
    automationNames: Object.fromEntries(
      ((automations.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]),
    ),
    settings: settingsMap,
    projects: (projects.data ?? []).map((r) => toProject(r as ProjectRow)),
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
        .order("occurred_at", { ascending: false }).limit(FEED_SIZE)
    : { data: [] as EventRow[] };

  // Runs reach a project the same way they do on Home: by repo. A GitHub
  // resource's name is "owner/repo", which is what a run records.
  const repoNames = resources
    .filter((r) => r.provider === "github")
    .map((r) => r.name);
  const { data: runRows } = repoNames.length
    ? await supabase
        .from("runs").select("*").in("repo", repoNames)
        .order("started_at", { ascending: false }).limit(RUNS_LIMIT)
    : { data: [] as RunRow[] };

  return {
    project: projectRow ? toProject(projectRow as ProjectRow) : null,
    resources,
    events: (eventRows ?? []).map((r) => toStoredEvent(r as EventRow)),
    runs: (runRows ?? []).map((r) => toRun(r as RunRow)),
  };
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
  const [agents, projects, setups] = await Promise.all([
    supabase.from("agent_list").select("*").order("created_at"),
    supabase.rpc("agent_projects"),
    supabase.from("agent_setups").select("id, name, key").order("created_at"),
  ]);
  const rows = (agents.data ?? []) as AgentRow[];
  const ids = rows.flatMap((r) => r.last_approval_id ?? []);
  const { data } = ids.length ? await supabase.from("task_agents").select("*").in("approval_id", ids) : { data: [] };
  const jobs = (data ?? []) as TaskAgentRow[];
  return {
    agents: rows.map((r) => ({ ...r, last: jobs.find((j) => j.approval_id === r.last_approval_id) ?? null })),
    projects: (projects.data ?? []) as AgentsData["projects"],
    setups: (setups.data ?? []) as AgentsData["setups"],
  };
}

export async function loadSettings(): Promise<SettingsData> {
  const supabase = await createClient();
  const [settings, models, providers, spend] = await Promise.all([
    supabase.from("settings").select("key,value").in("key", ["chat_monthly_cap_usd", "chat_default_model", "owner_name"]),
    supabase.from("chat_models").select("*").order("sort"),
    supabase.from("model_providers").select("*").order("created_at").order("id"),
    supabase.from("chat_spend").select("month_usd").maybeSingle(),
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
    projects: (projects.data ?? []).map((r) => toProject(r as ProjectRow)),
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

/** The Chat screen, with one conversation open or none. */
export async function loadChat(id: string | null, filter: ChatFilter): Promise<ChatData> {
  const supabase = await createClient();
  const [conversations, open, messages, specs, cards, agents, files, models, providers, spend, settings] = await Promise.all([
    supabase.rpc("search_chats", { query: filter.query, project: filter.project }),
    id ? supabase.from("conversations").select("*").eq("id", id).maybeSingle() : { data: null },
    id ? loadMessages(supabase, id) : [],
    id
      ? supabase.from("chat_specs").select("message_id, decision").eq("conversation_id", id).order("created_at", { ascending: false })
      : { data: [] },
    id ? supabase.from("chat_cards").select("*").eq("conversation_id", id).order("created_at") : { data: [] },
    id
      ? supabase.from("task_agents").select("*").eq("conversation_id", id).order("changed_at", { ascending: false })
      : { data: [] },
    id ? supabase.from("message_files").select("*").eq("conversation_id", id).order("position") : { data: [] },
    supabase.from("chat_models").select("*").order("sort"),
    supabase.from("model_providers").select("*").order("created_at").order("id"),
    supabase.from("chat_spend").select("month_usd").maybeSingle(),
    supabase.from("settings").select("key,value").in("key", ["chat_monthly_cap_usd", "chat_default_model"]),
  ]);
  const values = Object.fromEntries(
    ((settings.data ?? []) as { key: string; value: unknown }[]).map((s) => [s.key, s.value]),
  );
  const conversation = open.data as ConversationRow | null;
  const modelRows = (models.data ?? []) as ChatModelRow[];
  const usable = (modelId: unknown) => modelRows.find((m) => m.enabled && m.id === modelId)?.id;
  return {
    conversations: (conversations.data ?? []) as ChatListRow[],
    filter,
    conversation,
    messages,
    specs: (specs.data ?? []) as ChatSpecRow[],
    cards: (cards.data ?? []) as ChatCardRow[],
    agents: (agents.data ?? []) as TaskAgentRow[],
    files: (files.data ?? []) as MessageFileRow[],
    models: modelRows,
    providers: (providers.data ?? []) as ModelProviderRow[],
    selectedModel: usable(conversation?.model_id) ?? usable(values["chat_default_model"]) ??
      modelRows.find((m) => m.enabled)?.id ?? "",
    spentUsd: Number((spend.data as { month_usd: number } | null)?.month_usd ?? 0),
    capUsd: Number(values["chat_monthly_cap_usd"] ?? 0),
  };
}
