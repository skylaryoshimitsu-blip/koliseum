/**
 * Marks runs that stopped reporting.
 *
 * A session can vanish without saying so (its machine is reclaimed, the app is
 * closed), which would leave its run "running" for ever. Every post from the
 * session refreshes lastSeenAt; once that is too old the run is marked stale.
 * If the session comes back, its next post sets the run running again.
 */

import type { Store } from "../types.ts";

/** A running run with no update for this long is stale. */
export const RUN_STALE_AFTER_MINUTES = 120;

export interface CheckRunsInput {
  store: Pick<Store, "markStaleRuns">;
  now: Date;
}

/** Returns how many runs were marked. */
export async function checkRuns({ store, now }: CheckRunsInput): Promise<number> {
  const cutoff = new Date(now.getTime() - RUN_STALE_AFTER_MINUTES * 60_000);
  return store.markStaleRuns(cutoff.toISOString());
}
