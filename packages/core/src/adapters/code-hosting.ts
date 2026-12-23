/**
 * Layer: code hosting.
 *
 * Repositories, their branches and their CI signal. Backed by `connections`
 * rows with `provider = 'github'`.
 * Interface only.
 */

import type { Event, Resource, Timestamp } from "../types.ts";

export type CheckConclusion =
  | "success"
  | "failure"
  | "cancelled"
  | "timed_out"
  | "neutral"
  | "pending";

export interface Repository {
  externalId: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  url: string;
  pushedAt: Timestamp | null;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  url: string;
  updatedAt: Timestamp;
}

export interface CheckSummary {
  /** Identifies this one result, so a re-run is a new result. */
  id: string;
  name: string;
  conclusion: CheckConclusion;
  url: string | null;
  completedAt: Timestamp | null;
}

export interface CodeHostingAdapter {
  readonly id: string;
  /** Confirm the stored credential still works. */
  verify(signal?: AbortSignal): Promise<boolean>;
  listRepositories(signal?: AbortSignal): Promise<Repository[]>;
  listOpenPullRequests(repo: string, signal?: AbortSignal): Promise<PullRequestSummary[]>;
  listChecks(repo: string, ref: string, signal?: AbortSignal): Promise<CheckSummary[]>;
  /**
   * Events for ONE resource. The job decides which resources to call this for,
   * so that quiet resources can be detailed once a day instead of every run
   * (settings.quiet_after_days).
   */
  collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]>;
  /** Shape repositories as `resources` rows. */
  toResources(repositories: Repository[], connectionId: string): Resource[];
}
