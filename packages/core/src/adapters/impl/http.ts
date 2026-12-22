/**
 * Shared HTTP plumbing for the read-only provider adapters.
 *
 * Standard web APIs only (fetch, AbortSignal, Response). `fetch` and `sleep`
 * are injectable so the adapters can be driven from fixtures in tests without
 * touching the network.
 */

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

/** The token was rejected. The caller marks the connection failing or expired. */
export class AdapterAuthError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdapterAuthError";
    this.status = status;
  }
}

/** The provider is rate limiting and the budget of retries is spent. */
export class AdapterRateLimitError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number, message: string) {
    super(message);
    this.name = "AdapterRateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** Any other non-2xx response. */
export class AdapterHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdapterHttpError";
    this.status = status;
  }
}

export interface HttpClientOptions {
  /** Bearer token. Never logged. */
  token: string;
  /** Defaults to globalThis.fetch. */
  fetch?: FetchLike;
  /** Defaults to a real timer; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** How many times to wait out a rate limit before giving up. Default 2. */
  maxRetries?: number;
  /** Upper bound on a single wait, so one run cannot stall. Default 30s. */
  maxWaitMs?: number;
  extraHeaders?: Record<string, string>;
}

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_WAIT_MS = 30_000;

function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How long to wait before retrying, from whichever header the provider sent.
 * Returns null when the response carries no rate-limit signal.
 */
export function retryDelayMs(response: Response, now: number): number | null {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  // GitHub: a secondary limit sends this instead of Retry-After.
  const reset = response.headers.get("x-ratelimit-reset");
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (reset !== null && (remaining === null || remaining === "0")) {
    const at = Number(reset) * 1000;
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  return null;
}

/**
 * True when a 403 is really a rate limit rather than a permission problem.
 *
 * GitHub answers 403 with `x-ratelimit-remaining: 0` when the primary limit is
 * spent. Treating that as an auth failure would wrongly mark a healthy
 * connection as expired.
 */
export function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return response.headers.get("x-ratelimit-remaining") === "0";
}

export class HttpClient {
  readonly #token: string;
  readonly #fetch: FetchLike;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #maxRetries: number;
  readonly #maxWaitMs: number;
  readonly #extraHeaders: Record<string, string>;

  constructor(options: HttpClientOptions) {
    this.#token = options.token;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#sleep = options.sleep ?? realSleep;
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.#extraHeaders = options.extraHeaders ?? {};
  }

  /** GET a JSON body, retrying a rate limit a bounded number of times. */
  async getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    let attempt = 0;
    for (;;) {
      const response = await this.#fetch(url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: "application/json",
          ...this.#extraHeaders,
        },
        ...(signal ? { signal } : {}),
      });

      if (response.ok) return (await response.json()) as T;

      if (isRateLimited(response)) {
        const delay = retryDelayMs(response, Date.now()) ?? 1000;
        if (attempt >= this.#maxRetries || delay > this.#maxWaitMs) {
          throw new AdapterRateLimitError(
            delay,
            `rate limited by ${hostOf(url)}; giving up after ${attempt} retr${attempt === 1 ? "y" : "ies"}`,
          );
        }
        attempt += 1;
        await this.#sleep(delay);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new AdapterAuthError(
          response.status,
          `${hostOf(url)} rejected the token with ${response.status}`,
        );
      }

      throw new AdapterHttpError(
        response.status,
        `${hostOf(url)} returned ${response.status}`,
      );
    }
  }
}

/** Host only — never the full URL, which can carry identifiers. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "provider";
  }
}
