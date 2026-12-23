/** Job: read one project's current facts and recompute its health. */

import type { Connection, Project, Store } from "../types.ts";
import { computeHealth, type ComputeHealthResult } from "./compute-health.ts";

/** Plenty to cover the latest deploy and CI state. */
const EVENTS_PER_PROJECT = 50;

export async function refreshHealth(
  store: Store,
  project: Project,
  connections: Connection[],
  now: Date,
): Promise<ComputeHealthResult> {
  const resources = await store.listResourcesForProject(project.id);
  const events = await store.listHealthEventsForProject(project.id, EVENTS_PER_PROJECT);
  const warnings = await store.listDatabaseWarningsForProject(project.id);
  const used = new Set(resources.map((r) => r.connectionId));
  return await computeHealth({
    project, resources, events, warnings, store, now,
    connections: connections.filter((c) => used.has(c.id)),
  });
}
