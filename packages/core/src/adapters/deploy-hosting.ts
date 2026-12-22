/**
 * Layer: deploy hosting.
 *
 * Deployments, their state and their environment variable NAMES. Backed by
 * `connections` rows with `provider = 'vercel'`.
 * Interface only.
 */

import type { Event, Resource, SyncCursor, Timestamp } from "../types.js";

export type DeploymentState =
  | "queued"
  | "building"
  | "ready"
  | "error"
  | "cancelled";

export type DeployTarget = "production" | "preview";

export interface DeployProject {
  externalId: string;
  name: string;
  framework: string | null;
  /** Serverless region, e.g. `sin1`. */
  region: string | null;
  url: string | null;
}

export interface Deployment {
  externalId: string;
  projectExternalId: string;
  state: DeploymentState;
  target: DeployTarget;
  url: string | null;
  commitSha: string | null;
  createdAt: Timestamp;
  readyAt: Timestamp | null;
}

export interface DeployHostingAdapter {
  readonly id: string;
  verify(signal?: AbortSignal): Promise<boolean>;
  listProjects(signal?: AbortSignal): Promise<DeployProject[]>;
  listDeployments(
    projectExternalId: string,
    options?: { target?: DeployTarget; limit?: number; signal?: AbortSignal },
  ): Promise<Deployment[]>;
  /**
   * Environment variable NAMES present on a target.
   * Never returns values — Koliseum checks presence, not contents.
   */
  listEnvVarNames(
    projectExternalId: string,
    target: DeployTarget,
    signal?: AbortSignal,
  ): Promise<string[]>;
  pullEvents(
    cursor: SyncCursor,
    signal?: AbortSignal,
  ): Promise<{ events: Event[]; cursor: SyncCursor }>;
  toResources(projects: DeployProject[], connectionId: string): Resource[];
}
