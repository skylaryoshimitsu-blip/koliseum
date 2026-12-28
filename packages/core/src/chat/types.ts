/** Rows and messages of Chat, shared by the function that writes and the page that reads. */

import type { ModelProtocol } from "../adapters/models.ts";
import type { FileKind } from "./files.ts";
import type { ImportSource } from "./read-export.ts";
import type { Decision, GateType, RunStatus, Timestamp } from "../types.ts";

export interface ModelProviderRow {
  id: string;
  label: string;
  protocol: ModelProtocol;
  base_url: string;
  secret_name: string;
}

export interface ChatModelRow {
  id: string;
  provider_id: string;
  label: string;
  hint: string;
  input_price: number;
  cached_input_price: number;
  cache_write_price: number;
  output_price: number;
  long_input_from: number | null;
  long_input_factor: number;
  long_output_factor: number;
  max_output_tokens: number;
  options: Record<string, unknown>;
  enabled: boolean;
  sort: number;
  tools: ToolLevel;
  /** What it can read besides text. */
  files: Exclude<FileKind, "text" | "zip">[];
}

/** What a model may use in chat: nothing, lookups, or lookups and cards that suggest an action. */
export type ToolLevel = "none" | "read" | "act";

/** Something a reply looked up. Kept with it, so there is a record. */
export interface Lookup {
  tool: string;
  args: Record<string, unknown>;
  /** What the page calls it. */
  label: string;
  /** Null until it has finished. */
  ok: boolean | null;
  at: Timestamp;
}

/** A page a web answer came from. */
export interface WebSource {
  url: string;
  title: string;
}

/** Whether a chat may use the web. Never in a client's chats. */
export type WebSwitch = "on" | "off" | "never";

export type MessageStatus = "streaming" | "complete" | "cut_off" | "stopped" | "refused" | "failed";

export interface ConversationRow {
  id: string;
  title: string;
  /** Where it was written: here, or in an imported export. */
  source: "koliseum" | ImportSource;
  model_id: string | null;
  /** What it is about, out of the projects that are built: for context and specs. */
  project_id: string | null;
  /** The chat project it is kept in. */
  chat_project_id: string | null;
  tags: string[];
  /** What the model is told about the project, as it was when added. */
  context: string | null;
  context_at: Timestamp | null;
  updated_at: Timestamp;
}

/** A row of search_chats: the chat list. */
export interface ChatListRow extends Omit<ConversationRow, "context" | "context_at"> {
  /** Where the first word searched for turns up in a message. */
  snippet: string | null;
}

/** What the chat list is narrowed to. */
export interface ChatFilter {
  query: string;
}

/** A reply that was sent to the agent as a spec, and the gate's decision. */
export interface ChatSpecRow {
  message_id: string;
  decision: Decision;
}

/** An action a reply suggested, read from what it would act on. Nothing happens until it is confirmed. */
/** The agent fields are for a start card; a task's card has the repo too. */
export interface ChatCardRow extends AgentState {
  id: string;
  message_id: string;
  /** What it would decide, or start an agent on. */
  approval_id: string | null;
  kind: "task" | "approval" | "automation" | "start" | "research";
  state: "suggested" | "confirmed" | "dismissed";
  title: string;
  /** The task's spec, the approval's detail, or the brief for research. */
  detail: string | null;
  project: string | null;
  settled_at: Timestamp | null;
  /** For an approval: what was suggested, and where it stands now. */
  decision: Exclude<Decision, "pending"> | null;
  gate_type: GateType | null;
  approval_decision: Decision | null;
  /** For an automation. */
  automation_on: boolean | null;
  notify: "discord" | "home" | "both" | null;
  /** How the run it started went. Null until confirmed. */
  run_status: RunStatus | null;
  /** For a task: the names of the files that go with it. */
  files: string[];
}

/** Something the researcher looked for or opened. */
export interface ResearchStep {
  kind: "search" | "page";
  text: string;
}

/** Research started from a card. See `public.research_jobs`. */
export interface ResearchRow {
  id: string;
  action_id: string;
  conversation_id: string;
  title: string;
  brief: string;
  model: string;
  limit_usd: number;
  state: "starting" | "running" | "writing" | "done" | "failed";
  /** Why it was told to write up early. */
  cut_short: "stopped" | "limit" | "time" | null;
  stop_asked: boolean;
  searches: number;
  pages: number;
  /** Newest first. */
  lately: ResearchStep[];
  cost_usd: number;
  /** The report in the chat. */
  message_id: string | null;
  error: string | null;
  created_at: Timestamp;
  ended_at: Timestamp | null;
}

/** Where an agent works, and once started, how it is doing. */
export interface AgentState {
  agent_repo: string | null;
  agent_progress: AgentProgress | null;
  agent_error: string | null;
  session_url: string | null;
  run_summary: string | null;
  prs: { number: number; url: string }[] | null;
  /** A client's project: the agent runs without the owner's keys. */
  client: boolean;
}

/** A task whose spec is approved. See `public.task_agents`. */
export interface TaskAgentRow extends AgentState {
  approval_id: string;
  conversation_id: string | null;
  message_id: string | null;
  title: string;
  detail: string | null;
  project: string | null;
  task_status: "open" | "in_progress" | "blocked" | "done" | "cancelled";
  changed_at: Timestamp;
  /** When Stop was pressed on the latest agent. */
  stop_requested_at: Timestamp | null;
  /** What the latest agent was asked to change, or null when it started from the spec. */
  changes: string | null;
}

/** A standing job for one project. See `public.agent_list`. */
export interface AgentRow {
  id: string;
  name: string;
  job: string;
  project_id: string;
  project: string;
  paused: boolean;
  /** The approval of its latest approved job, which is that job's page. */
  last_approval_id: string | null;
  /** 0 is Sunday. Null with an hour means every day. */
  schedule_day: number | null;
  /** Manila time. Null means only when the owner runs it. */
  schedule_hour: number | null;
  next_run_at: Timestamp | null;
  /** The approval of a job that waits for the owner. */
  waiting_approval_id: string | null;
  /** The setup it runs with. Null is the one every agent starts with. */
  setup_id: string | null;
  setup: string | null;
}

/** An agent that runs in Claude by itself and reports here. See `public.claude_agents`. */
export interface ClaudeAgentRow {
  key: string;
  name: string;
  task_id: string;
  schedule: string;
  next_due_at: Timestamp | null;
  state: "new" | "started" | "waiting" | "finished" | "failed" | "missed" | "quiet";
  summary: string | null;
  session_id: string | null;
  reported_at: Timestamp | null;
  handled_at: Timestamp | null;
}

/** A scheduled task with its own model and accounts. See `public.agent_setups`. */
export interface AgentSetupRow {
  id: string;
  name: string;
  /** Names its two function secrets: AGENT_SETUP_<key>_FIRE_URL and _TOKEN. */
  key: string;
}

/** See `public.agent_work`. */
export type AgentProgress = "starting" | "started" | "refused" | "unclear" | "quiet" | RunStatus;

export interface MessageRow {
  id: string;
  seq: number;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  status: MessageStatus;
  error: string | null;
  input_tokens: number | null;
  cached_input_tokens: number | null;
  cache_write_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  /** The part of cost_usd that went on reading the web. */
  web_usd: number;
  cost_estimated: boolean;
  lookups: Lookup[];
  created_at: Timestamp;
}

/** A file attached to a message. */
export interface MessageFileRow {
  id: string;
  message_id: string;
  position: number;
  name: string;
  kind: FileKind;
  size: number;
  /** Its name in the chat-files bucket. */
  path: string;
}

/** What begin_chat_turn returns. */
export interface ChatTurn {
  conversation_id: string;
  message_id: string;
  model: ChatModelRow;
  provider: ModelProviderRow;
  context: string | null;
  history: HistoryMessage[];
}

/** A saved message, with its files still to be read. */
export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  files?: Pick<MessageFileRow, "path" | "name" | "kind">[];
}

/** The columns a finished reply fills in. */
export type ReplyResult = Pick<MessageRow,
  | "content" | "status" | "error" | "input_tokens" | "cached_input_tokens"
  | "cache_write_tokens" | "output_tokens" | "cost_usd" | "web_usd" | "cost_estimated" | "lookups">;

/** One line of the function's answer: newline-delimited JSON. */
export type ChatLine =
  | { type: "start"; conversationId: string; messageId: string }
  | { type: "text"; text: string }
  | { type: "lookup"; label: string }
  | { type: "end"; result: ReplyResult };
