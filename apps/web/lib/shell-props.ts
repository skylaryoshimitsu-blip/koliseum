import { freshness, type Connection, type Project, type SyncState } from "@koliseum/core";
import type { ShellProject, EngineStatus } from "@/components/shell.tsx";

export function shellProjects(projects: Project[]): ShellProject[] {
  return [...projects]
    .sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.name.localeCompare(b.name)))
    .map((p) => ({ id: p.id, name: p.name, health: p.health }));
}

export function engineStatus(
  connections: Connection[],
  syncStates: SyncState[],
  now: Date,
): EngineStatus {
  return {
    online: !freshness(syncStates, now).stale,
    connectionsOk: connections.filter((c) => c.status === "ok").length,
    connectionsTotal: connections.length,
  };
}
