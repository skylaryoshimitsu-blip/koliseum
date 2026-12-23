/**
 * Shapes and constants shared by the server loaders and the client components.
 *
 * Kept apart from `data.ts` on purpose: that module reaches for `next/headers`,
 * so a client component importing a value from it would drag server-only code
 * into the browser bundle and fail the build.
 */

import type {
  Approval, AutomationView, ChatModelRow, Connection, ConversationRow, DatabaseWarning, MessageRow, ModelProviderRow, Project, Resource, Run, StoredEvent, SyncState,
} from "@koliseum/core";

/** How many events the feed shows. */
export const FEED_SIZE = 50;

/** How many recent agent runs Home shows. */
export const RUNS_LIMIT = 25;

/** How many conversations the Chat list shows, newest first. */
export const CONVERSATIONS_LIMIT = 200;

/**
 * How many recent events to load. The feed shows FEED_SIZE; the rest are what
 * the project cards count deploys and pull requests from. Phase 1 volume is
 * small enough for this; a longer history would want a database view.
 */
export const EVENT_WINDOW = 500;

/** A pending gate, with the repo of the run that raised it for context. */
export interface ApprovalView {
  approval: Approval;
  repo: string | null;
  branch: string | null;
}

export interface HomeData {
  /** Non-secret configuration, including the owner's display name. */
  settings: Record<string, unknown>;
  projects: Project[];
  resources: Resource[];
  events: StoredEvent[];
  connections: Connection[];
  syncStates: SyncState[];
  runs: Run[];
  approvals: ApprovalView[];
  /** Automation names by id, to label their runs. */
  automationNames: Record<string, string>;
  /** The latest morning brief, or null before the first. */
  brief: { output: string; at: string } | null;
  /** Open database warnings a recent check found as new. */
  warnings: DatabaseWarning[];
}

export interface AutomationsData {
  views: AutomationView[];
  runsLastDay: number;
}

export interface ProjectDetail {
  project: Project | null;
  resources: Resource[];
  events: StoredEvent[];
  /** Every run, linked to this project at read time by repo. */
  runs: Run[];
}

export interface ChatData {
  /** Newest first. */
  conversations: ConversationRow[];
  /** The open one, or null on a new chat. */
  conversation: ConversationRow | null;
  messages: MessageRow[];
  models: ChatModelRow[];
  providers: ModelProviderRow[];
  selectedModel: string;
  spentUsd: number;
  capUsd: number;
}
