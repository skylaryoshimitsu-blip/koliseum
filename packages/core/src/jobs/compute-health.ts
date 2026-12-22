/**
 * Job: computeHealth — stub.
 *
 * Rolls recent events and connection status up into a single `projects.health`
 * value plus a human-readable `health_reason`.
 *
 * Runtime contract: standard web APIs only (fetch, AbortSignal, URL,
 * crypto.subtle). No Node-only modules — this runs on edge/serverless.
 */

import type {
  ConnectionStatus,
  Event,
  Health,
  Timestamp,
} from "../types.ts";

export interface ComputeHealthInput {
  projectId: string;
  /** Events considered for the rollup, newest first. */
  events: Event[];
  /** Status of every connection feeding this project. */
  connectionStatuses: ConnectionStatus[];
  /** Evaluation time, so the result is deterministic in tests. */
  now: Timestamp;
  signal?: AbortSignal;
}

export interface ComputeHealthResult {
  projectId: string;
  health: Health;
  /** Short explanation stored in `projects.health_reason`. */
  reason: string | null;
  /** True when the value differs from what is already stored. */
  changed: boolean;
}

/**
 * Not implemented yet — scaffold only.
 */
export async function computeHealth(
  input: ComputeHealthInput,
): Promise<ComputeHealthResult> {
  void input;
  throw new Error("computeHealth: not implemented");
}
