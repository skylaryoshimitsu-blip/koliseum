/**
 * Job: store what one signature-checked webhook delivery says.
 *
 * The caller has already verified the signature. Events use the same external
 * ids as the sync, so a delivery repeated, or polled later, is stored once.
 */

import { githubRepoId, githubWebhookEvent } from "../adapters/impl/github-webhook.ts";
import { vercelProjectId, vercelWebhookEvent } from "../adapters/impl/vercel-webhook.ts";
import type { Connection, Event, Resource, Store } from "../types.ts";
import { refreshHealth } from "./refresh-health.ts";

export interface ReceiveWebhookInput {
  provider: "github" | "vercel";
  /** GitHub's x-github-event header; unused for Vercel. */
  kind: string;
  delivery: unknown;
  store: Store;
  now: Date;
  /** Reads a resource's current events from the provider; used for failure reasons. */
  collect?: (resource: Resource, connection: Connection) => Promise<Event[]>;
}

export interface ReceiveWebhookResult {
  outcome: "stored" | "duplicate" | "ignored";
  /** Why it was ignored, or the title of the event. */
  detail: string;
}

export async function receiveWebhook(input: ReceiveWebhookInput): Promise<ReceiveWebhookResult> {
  const { provider, kind, delivery, store, now, collect } = input;

  const externalId = provider === "github" ? githubRepoId(delivery) : vercelProjectId(delivery);
  if (externalId === null) return ignored("not about a repo or project");
  const resource = await store.findResource(provider, externalId);
  if (resource === null) return ignored("not a known resource yet; the sync will add it");
  if (resource.hidden) return ignored(`${resource.name} is hidden`);

  let event = provider === "github"
    ? githubWebhookEvent(kind, delivery, resource)
    : vercelWebhookEvent(delivery, resource);
  if (event === null) return ignored("nothing to record");

  const connections = await store.listConnections();
  const connection = connections.find((c) => c.id === resource.connectionId);
  if (event.type === "deployment.error" && collect && connection) {
    try {
      const id = event.externalId;
      event = (await collect(resource, connection)).find((e) => e.externalId === id) ?? event;
    } catch {
      // The failure still matters without its reason.
    }
  }

  if (resource.projectId !== null) {
    event = { ...event, payload: { ...event.payload, projectId: resource.projectId } };
  }
  const added = await store.insertEvents([event], resource.id);
  if (added === 0) return { outcome: "duplicate", detail: event.title };

  if (resource.projectId !== null) {
    const project = (await store.listProjects()).find((p) => p.id === resource.projectId);
    // The event is stored either way; the next sync recomputes health too.
    if (project) await refreshHealth(store, project, connections, now).catch(() => undefined);
  }
  return { outcome: "stored", detail: event.title };
}

function ignored(detail: string): ReceiveWebhookResult {
  return { outcome: "ignored", detail };
}
