/**
 * The only two Supabase values the dashboard is allowed to know.
 *
 * Both are publishable and designed to be sent to a browser. The service role
 * key is never read here, never imported, and must never appear in this app:
 * every write the dashboard makes goes through row level security as the
 * signed-in owner.
 */

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(
      `${name} is not set. Add it to .env.local for local work and to the ` +
        `hosting project's environment variables for deploys.`,
    );
  }
  return value;
}

export const SUPABASE_URL = required(
  "NEXT_PUBLIC_SUPABASE_URL",
  process.env.NEXT_PUBLIC_SUPABASE_URL,
);

export const SUPABASE_PUBLISHABLE_KEY = required(
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);
