/**
 * Layer: deploy hosting.
 *
 * Deployments, their state and their environment variable NAMES. Backed by
 * `connections` rows with `provider = 'vercel'`.
 * Interface only.
 */

import type { Event, Resource, Timestamp } from "../types.ts";

/** Vercel's deployment states, lowercased. Verified against the published API spec. */
export type DeploymentState =
  | "blocked"
  | "building"
  | "canceled"
  | "deleted"
  | "error"
  | "initializing"
  | "queued"
  | "ready";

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

/** What one deployment was built from, and why it failed. */
export interface DeploymentDetails {
  errorMessage: string | null;
  branch: string | null;
  commitMessage: string | null;
  /** Its page in the provider's dashboard. */
  inspectorUrl: string | null;
}

export interface DeployHostingAdapter {
  readonly id: string;
  verify(signal?: AbortSignal): Promise<boolean>;
  listProjects(signal?: AbortSignal): Promise<DeployProject[]>;
  listDeployments(
    projectExternalId: string,
    options?: { target?: DeployTarget; limit?: number; signal?: AbortSignal },
  ): Promise<Deployment[]>;
  getDeployment(externalId: string, signal?: AbortSignal): Promise<DeploymentDetails>;
  /** The end of a build's log, oldest line first. May contain code or secrets. */
  getBuildLog(externalId: string, signal?: AbortSignal): Promise<string[]>;
  /**
   * Environment variable NAMES present on a target.
   * Never returns values — Koliseum checks presence, not contents.
   */
  listEnvVarNames(
    projectExternalId: string,
    target: DeployTarget,
    signal?: AbortSignal,
  ): Promise<string[]>;
  /**
   * Events for ONE resource. The job decides which resources to call this for,
   * so that quiet resources can be detailed once a day instead of every run
   * (settings.quiet_after_days).
   */
  collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]>;
  toResources(projects: DeployProject[], connectionId: string): Resource[];
}
