/**
 * The slice of the Deno runtime this engine uses.
 *
 * Declared here rather than pulled in as a dependency so `tsc` can check the
 * source without the whole Deno type surface. The runtime itself is supplied
 * by Supabase's Edge Function host; this file emits nothing.
 */

declare namespace Deno {
  const env: {
    get(key: string): string | undefined;
  };

  function serve(
    handler: (request: Request) => Response | Promise<Response>,
  ): unknown;

  function serve(
    options: { port?: number; hostname?: string },
    handler: (request: Request) => Response | Promise<Response>,
  ): unknown;
}

/** Supabase's Edge runtime: keeps the function alive for work after the response. */
declare namespace EdgeRuntime {
  function waitUntil(promise: Promise<unknown>): void;
}
