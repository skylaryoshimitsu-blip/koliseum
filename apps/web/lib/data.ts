/**
 * Everything the Home screen reads, in one round of queries.
 *
 * All of it goes through row level security as the signed-in owner: an
 * unauthenticated request gets empty arrays rather than an error, which is why
 * the page checks the session before calling any of this.
 */

import {
  toApproval, toConnection, toProject, toResource, toRun, toStoredEvent, toSyncState,
  type ApprovalRow, type ConnectionRow, type ProjectRow, type ResourceRow,
  type EventRow, type RunRow, type SyncStateRow,
} from "@koliseum/core";
import { createClient } from "./supabase/server.ts";
import {
  EVENT_WINDOW, FEED_SIZE, RUNS_LIMIT,
  type ApprovalView, type HomeData, type ProjectDetail,
} from "./shapes.ts";
import type { Connection, Project, SyncState } from "@koliseum/core";

export { FEED_SIZE } from "./shapes.ts";
export type { HomeData, ProjectDetail } from "./shapes.ts";


export async function loadHome(): Promise<HomeData> {
  const supabase = await createClient();

  const [projects, resources, events, connections, syncStates, settings, runs, approvals] =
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
      // Pending gates, with the repo/branch of the run that raised each.
      supabase
        .from("approvals")
        .select("*, runs(repo, branch)")
        .eq("decision", "pending")
        .order("created_at", { ascending: false }),
    ]);

  const settingsMap: Record<string, unknown> = {};
  for (const row of (settings.data ?? []) as { key: string; value: unknown }[]) {
    settingsMap[row.key] = row.value;
  }

  return {
    settings: settingsMap,
    projects: (projects.data ?? []).map((r) => toProject(r as ProjectRow)),
    resources: (resources.data ?? []).map((r) => toResource(r as ResourceRow)),
    events: (events.data ?? []).map((r) => toStoredEvent(r as EventRow)),
    connections: (connections.data ?? []).map((r) => toConnection(r as ConnectionRow)),
    syncStates: (syncStates.data ?? []).map((r) => toSyncState(r as SyncStateRow)),
    runs: (runs.data ?? []).map((r) => toRun(r as RunRow)),
    approvals: (approvals.data ?? []).map((row): ApprovalView => {
      const { runs: run, ...approvalRow } = row as ApprovalRow & {
        runs: { repo: string | null; branch: string | null } | null;
      };
      return {
        approval: toApproval(approvalRow as ApprovalRow),
        repo: run?.repo ?? null,
        branch: run?.branch ?? null,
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
