/**
 * Shapes and constants shared by the server loaders and the client components.
 *
 * Kept apart from `data.ts` on purpose: that module reaches for `next/headers`,
 * so a client component importing a value from it would drag server-only code
 * into the browser bundle and fail the build.
 */

import type {
  AgentRow, AgentSetupRow, Approval, AutomationView, ChatCardRow, ChatFilter, ChatListRow, ChatModelRow, ChatSpecRow, ClaudeAgentRow, Connection, ConversationRow, DatabaseWarning, MessageFileRow, MessageRow, ModelProviderRow, NoticeKind, Project, ResearchRow, Resource, Run, StoredEvent, SyncState, ScheduledAgent, TaskAgentRow, TodayTask, WebSwitch,
} from "@koliseum/core";

/** How many events and runs a card shows at a time, and their own pages. */
export const EVENTS_SHOWN = 10;
export const RUNS_SHOWN = 3;
export const PAGE_SIZE = 25;

/** How many events a project page loads to go through. */
export const PROJECT_EVENTS = 50;

/** How long Home keeps an approved task after its spec was approved or an agent last started. */
export const AGENT_TASK_DAYS = 14;

/** How many recent runs Home and a project page load to go through. */
export const RUNS_WINDOW = 50;

/**
 * How many recent events Home loads to go through, and to count the deploys and
 * pull requests on the project cards from. The Activity page has all of them.
 */
export const EVENT_WINDOW = 500;

/** A pending gate, with the repo of the run that raised it, or the project of its task. */
export interface ApprovalView {
  approval: Approval;
  repo: string | null;
  branch: string | null;
  project: string | null;
  /** An agent's scheduled job or a new project's first version. */
  scheduled: boolean;
  /** Where an agent would work on it: one tap approves the spec and starts the agent. */
  agentRepo: string | null;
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
  /** Agents in Claude that wait for the owner or went wrong. */
  claudeAgents: ClaudeAgentRow[];
  tasks: TodayTask[];
  /** This month's AI spend, or null when it could not be read. */
  spend: AiSpend | null;
}

export interface AiSpend {
  /** Chat replies, by model, largest first, with the web as a line of its own. */
  chat: { model: string; usd: number }[];
  /** Agent sessions. `priced` of the `sessions` have a cost. */
  agents: { usd: number; sessions: number; priced: number };
  /** Those of the last five weeks with a cost, newest first. */
  weeks: SpendPeriod[];
  /** This month, or null while it has no cost. */
  month: SpendPeriod | null;
}

export interface SpendPeriod {
  /** Its first day, as YYYY-MM-DD. */
  starts: string;
  chats: number;
  web: number;
  agents: number;
  research: number;
}

/** One page of a longer list. */
export interface PageOf<T> {
  rows: T[];
  page: number;
  pages: number;
  total: number;
}

export interface EventView {
  event: StoredEvent;
  project: Project | null;
}

export type RunKind = "agent_session" | "automation";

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
  /** Those that run in Claude by themselves. */
  claude: ClaudeAgentRow[];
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

export interface ChatData extends OpenChat {
  /** Newest first, narrowed to the filter. */
  conversations: ChatListRow[];
  filter: ChatFilter;
  /** The projects chats are kept in, by name. */
  chatProjects: { id: string; name: string }[];
}

/** One conversation and what writing in it needs. */
export interface OpenChat {
  /** The open one, or null on a new chat. */
  conversation: ConversationRow | null;
  messages: MessageRow[];
  /** Newest first; a rejected one can be followed by another. */
  specs: ChatSpecRow[];
  /** Actions its replies suggested, in order. */
  cards: ChatCardRow[];
  /** Research its cards started. */
  research: ResearchRow[];
  /** Tasks its replies made whose spec is approved, newest first. */
  agents: TaskAgentRow[];
  /** Attached to its messages, in order. */
  files: MessageFileRow[];
  models: ChatModelRow[];
  providers: ModelProviderRow[];
  selectedModel: string;
  /** Whether it may use the web. A new chat may not until switched on. */
  web: WebSwitch;
  spentUsd: number;
  capUsd: number;
}

export interface SettingsData {
  /** Null when it could not be read, so the form never saves over it. */
  chat: { capUsd: number; spentUsd: number; defaultModel: string; models: ChatModelRow[]; providers: ModelProviderRow[] } | null;
  name: string | null;
  /** The kinds that raise no alert in Koliseum, and those not sent to Discord. */
  off: { koliseum: NoticeKind[]; discord: NoticeKind[] } | null;
  /** The phones and browsers that get alerts, or null when they could not be read. */
  devices: PushDeviceRow[] | null;
}

/** A row of public.push_devices, without what is needed to send to it. */
export interface PushDeviceRow {
  id: string;
  endpoint: string;
  label: string;
  created_at: string;
}
