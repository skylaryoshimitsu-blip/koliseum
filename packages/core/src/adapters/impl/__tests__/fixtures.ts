/**
 * Canned responses for the adapter tests. No network is touched: every test
 * supplies its own `fetch` and a `sleep` that returns immediately, so a
 * rate-limit path is exercised without really waiting.
 */

import type { FetchLike } from "../http.ts";

export interface Call {
  url: string;
}

export interface StubResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * Builds a fetch that answers by matching a substring of the URL, in order.
 * An unmatched URL fails the test loudly rather than returning something
 * plausible.
 */
export function stubFetch(
  routes: [match: string, response: StubResponse | StubResponse[]][],
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const queues = new Map<string, StubResponse[]>();
  for (const [match, response] of routes) {
    queues.set(match, Array.isArray(response) ? [...response] : [response]);
  }

  const fetch: FetchLike = async (url) => {
    calls.push({ url });
    for (const [match, queue] of queues) {
      if (!url.includes(match)) continue;
      const next = queue.length > 1 ? queue.shift()! : queue[0]!;
      const status = next.status ?? 200;
      return new Response(
        next.body === undefined ? "" : JSON.stringify(next.body),
        { status, headers: { "content-type": "application/json", ...(next.headers ?? {}) } },
      );
    }
    throw new Error(`no fixture for ${url}`);
  };

  return { fetch, calls };
}

/** A sleep that records what it was asked to wait, without waiting. */
export function fakeSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    waits,
  };
}

export const RATE_LIMIT_HEADERS = { "retry-after": "1" };
/** GitHub's primary-limit shape: 403, not 429. */
export const GITHUB_PRIMARY_LIMIT_HEADERS = {
  "x-ratelimit-remaining": "0",
  "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 2),
};

export const GH_REPO = {
  id: 12345,
  full_name: "skylaryoshimitsu-blip/koliseum",
  default_branch: "main",
  private: false,
  archived: false,
  html_url: "https://github.com/skylaryoshimitsu-blip/koliseum",
  pushed_at: "2026-12-22T03:00:00Z",
};

export const GH_PULL = {
  number: 7,
  title: "Add the sync loop",
  state: "open",
  draft: false,
  merged_at: null,
  html_url: "https://github.com/skylaryoshimitsu-blip/koliseum/pull/7",
  updated_at: "2026-12-22T04:00:00Z",
};

export const GH_COMMIT = {
  sha: "abc1234def",
  html_url: "https://github.com/skylaryoshimitsu-blip/koliseum/commit/abc1234def",
  commit: { message: "Add the sync loop\n\nbody", author: { date: "2026-12-22T03:30:00Z" } },
};

export const VC_PROJECT = { id: "prj_123", name: "koliseum-web", framework: "nextjs" };

export const VC_DEPLOYMENT_FAILED = {
  uid: "dpl_bad",
  name: "koliseum-web",
  url: "koliseum-web-abc.vercel.app",
  state: "ERROR",
  target: "production",
  created: 1766000000000,
  errorCode: "BUILD_FAILED",
  errorMessage: "Command \"pnpm build\" exited with 1",
};

export const VC_DEPLOYMENT_OK = {
  uid: "dpl_good",
  name: "koliseum-web",
  url: "koliseum-web-xyz.vercel.app",
  state: "READY",
  target: "preview",
  created: 1766000100000,
  ready: 1766000200000,
};

export const SB_PROJECT = {
  id: "zhdk",
  ref: "zhdkftiljrajirtqcshi",
  name: "koliseum",
  region: "ap-southeast-1",
  status: "ACTIVE_HEALTHY",
  created_at: "2026-12-21T21:12:59Z",
  database: { version: "17.12.0.010" },
};

export const SB_SECURITY_LINTS = {
  lints: [
    {
      name: "rls_disabled_in_public",
      title: "RLS disabled in public",
      level: "ERROR",
      categories: ["SECURITY"],
      detail: "Table public.widgets is public but RLS is not enabled",
      remediation: "https://supabase.com/docs/guides/database/database-linter",
    },
    {
      name: "unindexed_fk",
      title: "Unindexed foreign key",
      level: "INFO",
      categories: ["PERFORMANCE"],
      detail: "noise that should not become an event",
    },
  ],
};
