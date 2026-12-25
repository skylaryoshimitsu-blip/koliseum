/**
 * Shapes and constants shared by the server loaders and the client components.
 *
 * Kept apart from `data.ts` on purpose: that module reaches for `next/headers`,
 * so a client component importing a value from it would drag server-only code
 * into the browser bundle and fail the build.
 */

import type {
  AgentRow, AgentSetupRow, Approval, AutomationView, ChatCardRow, ChatFilter, ChatListRow, ChatModelRow, ChatSpecRow, Connection, ConversationRow, DatabaseWarning, MessageFileRow, MessageRow, ModelProviderRow, Project, Resource, Run, StoredEvent, SyncState, ScheduledAgent, TaskAgentRow, TodayTask,
} from "@koliseum/core";

/** How many events the feed shows. */
export const FEED_SIZE = 50;

/** How long Home keeps an approved task after its spec was approved or an agent last started. */
export const AGENT_TASK_DAYS = 14;

/** How many recent agent runs Home shows. */
export const RUNS_LIMIT = 25;

/**
 * How many recent events to load. The feed shows FEED_SIZE; the rest are what
 * the project cards count deploys and pull requests from. Phase 1 volume is
 * small enough for this; a longer history would want a database view.
 */
export const EVENT_WINDOW = 500;

/** A pending gate, with the repo of the run that raised it, or the project of its task. */
export interface ApprovalView {
  approval: Approval;
  repo: string | null;
  branch: string | null;
  project: string | null;
  /** An agent's scheduled job or a new project's first version, which one tap approves and starts. */
  scheduled: boolean;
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
  /** Tasks with an approved spec, not done yet, newest first. */
  agents: TaskAgentRow[];
  /** Automation names by id, to label their runs. */
  automationNames: Record<string, string>;
  /** The latest morning brief, or null before the first. */
  brief: { output: string; at: string } | null;
  /** Open database warnings a recent check found as new. */
  warnings: DatabaseWarning[];
  /** For the Today card: every agent, and tasks in progress or finished in the last day. */
  schedule: ScheduledAgent[];
  tasks: TodayTask[];
  /** This month's AI spend, or null when it could not be read. */
  spend: AiSpend | null;
}

export interface AiSpend {
  /** Chat replies, by model, largest first. */
  chat: { model: string; usd: number }[];
  /** Agent sessions. `priced` of the `sessions` have a cost. */
  agents: { usd: number; sessions: number; priced: number };
}

export interface AutomationsData {
  views: AutomationView[];
  runsLastDay: number;
}

/** An agent, with the job it did last. */
export interface AgentView extends AgentRow {
  last: TaskAgentRow | null;
}

/** A new project that is not completely made. */
export interface UnfinishedProject {
  name: string;
  kind: "zenyra" | "personal";
  about: string;
  with_database: boolean;
  error: string | null;
}

export interface AgentsData {
  agents: AgentView[];
  /** The projects an agent can work on. */
  projects: { id: string; name: string; repo: string }[];
  /** What it can run with, besides the standard one. */
  setups: AgentSetupRow[];
}

export interface ProjectDetail {
  project: Project | null;
  resources: Resource[];
  events: StoredEvent[];
  /** Every run, linked to this project at read time by repo. */
  runs: Run[];
}

export interface ChatData {
  /** Newest first, narrowed to the filter. */
  conversations: ChatListRow[];
  filter: ChatFilter;
  /** The open one, or null on a new chat. */
  conversation: ConversationRow | null;
  messages: MessageRow[];
  /** Newest first; a rejected one can be followed by another. */
  specs: ChatSpecRow[];
  /** Actions its replies suggested, in order. */
  cards: ChatCardRow[];
  /** Tasks its replies made whose spec is approved, newest first. */
  agents: TaskAgentRow[];
  /** Attached to its messages, in order. */
  files: MessageFileRow[];
  models: ChatModelRow[];
  providers: ModelProviderRow[];
  selectedModel: string;
  spentUsd: number;
  capUsd: number;
}

export interface SettingsData {
  /** Null when it could not be read, so the form never saves over it. */
  chat: { capUsd: number; spentUsd: number; defaultModel: string; models: ChatModelRow[]; providers: ModelProviderRow[] } | null;
  name: string | null;
}
