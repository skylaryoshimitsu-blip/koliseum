/** Turns a Vercel webhook delivery into the event the sync would have stored. */

import type { Event, Resource } from "../../types.ts";
import type { DeploymentState } from "../deploy-hosting.ts";
import { deploymentEvent } from "./vercel.ts";

interface VcDelivery {
  type?: string;
  createdAt?: number | string;
  payload?: {
    project?: { id?: string };
    deployment?: { id?: string; url?: string | null };
    target?: string | null;
  };
}

const STATES: Record<string, DeploymentState> = {
  "deployment.created": "building",
  "deployment.succeeded": "ready",
  "deployment.error": "error",
  "deployment.canceled": "canceled",
};

/** The provider id of the project a delivery is about, or null. */
export function vercelProjectId(delivery: unknown): string | null {
  return (delivery as VcDelivery | null)?.payload?.project?.id ?? null;
}

/**
 * A failed deploy's delivery carries no reason; the receiver looks that up.
 */
export function vercelWebhookEvent(delivery: unknown, project: Resource): Event | null {
  const d = delivery as VcDelivery;
  const state = STATES[d.type ?? ""];
  const deployment = d.payload?.deployment;
  if (!state || !deployment?.id) return null;

  const time = new Date(d.createdAt ?? Number.NaN);
  const at = (Number.isFinite(time.getTime()) ? time : new Date()).toISOString();
  return deploymentEvent(project.name, {
    externalId: deployment.id,
    state,
    target: d.payload?.target === "production" ? "production" : "preview",
    url: deployment.url ? `https://${deployment.url.replace(/^https?:\/\//, "")}` : null,
    createdAt: at,
    readyAt: null,
    reason: null,
  });
}
