/** Calls one of Koliseum's own functions from the page, as the signed-in owner. */

import { createClient } from "./supabase/client.ts";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./supabase/env.ts";

export async function callFunction<T>(name: "pull-request" | "lessons" | "new-project" | "database-changes" | "alerts" | "go-live", body: Record<string, unknown>): Promise<T> {
  const { data: { session } } = await createClient().auth.getSession();
  const response = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${session?.access_token ?? ""}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? "That did not go through. Try again.");
  return answer;
}

export const wordsOf = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError) ? e.message : "Koliseum could not be reached. Try again.";
