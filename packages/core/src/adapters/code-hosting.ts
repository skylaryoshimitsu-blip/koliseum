/**
 * Layer: code hosting.
 *
 * Repositories, their branches and their CI signal. Backed by `connections`
 * rows with `provider = 'github'`.
 * Interface only.
 */

import type { Event, Resource, SyncCursor, Timestamp } from "../types.js";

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
  /** Normalised activity since `cursor`, for the `events` table. */
  pullEvents(
    cursor: SyncCursor,
    signal?: AbortSignal,
  ): Promise<{ events: Event[]; cursor: SyncCursor }>;
  /** Shape repositories as `resources` rows. */
  toResources(repositories: Repository[], connectionId: string): Resource[];
}
