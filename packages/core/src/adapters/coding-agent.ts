/**
 * Layer: coding agent.
 *
 * Dispatches work to an autonomous coding agent and reports back on its runs.
 * Interface only.
 */

import type { Timestamp } from "../types.js";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "blocked"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface AgentRunRequest {
  /** Repository the agent should work in, as `owner/name`. */
  repo: string;
  /** Branch the agent is expected to push to. */
  branch: string;
  prompt: string;
  signal?: AbortSignal;
}

export interface AgentRun {
  id: string;
  status: AgentRunStatus;
  repo: string;
  branch: string;
  url: string | null;
  startedAt: Timestamp;
  endedAt: Timestamp | null;
  /** Populated when `status` is `failed` or `blocked`. */
  error: string | null;
}

export interface CodingAgentAdapter {
  readonly id: string;
  start(request: AgentRunRequest): Promise<AgentRun>;
  get(runId: string, signal?: AbortSignal): Promise<AgentRun>;
  cancel(runId: string, signal?: AbortSignal): Promise<void>;
}
