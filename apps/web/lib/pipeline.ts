/**
 * Zenyra Pipeline's inbox, called from the page with the owner's own sign-in.
 * Pipeline checks that sign-in with Koliseum itself, so no secret is shared.
 */

import { createClient } from "./supabase/client.ts";

const INBOX = `${process.env.NEXT_PUBLIC_PIPELINE_URL ?? "https://pipeline.zenyra.app"}/api/dm-draft?view=inbox`;

export interface Prospect {
  id: string;
  name: string;
  title: string | null;
  agency: string | null;
  tier: string | null;
  linkedin: string | null;
  stage: string;
  /** Their last message is newer than yours. */
  waiting: boolean;
  replied_at: string | null;
  messaged_at: string | null;
}
export interface Message { id: string; from: "them" | "you"; text: string; at: string }
export interface Draft { text: string; words: number; problems: string[] }

async function ask<T>(query: Record<string, string>, body?: Record<string, unknown>): Promise<T> {
  const { data: { session } } = await createClient().auth.getSession();
  const response = await fetch(`${INBOX}&${new URLSearchParams(query)}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${session?.access_token ?? ""}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? "Zenyra Pipeline did not answer. Try again.");
  return answer;
}

export const listProspects = () => ask<{ waiting: Prospect[]; recent: Prospect[] }>({});
export const findProspects = (q: string) => ask<{ found: Prospect[] }>({ q });
export const openProspect = (contact: string) => ask<{ person: Prospect; messages: Message[] }>({ contact });
export const draftAnswers = (contact_id: string, their_words: string) =>
  ask<{ drafts: Draft[] }>({}, { action: "draft", contact_id, their_words });
/** Saying it twice is safe: Pipeline logs the same message to the same person once a day. */
export const logSent = (contact_id: string, their_words: string, text: string) =>
  ask<{ stage: string | null; next_followup: string | null }>({}, { action: "sent", contact_id, their_words, text });

export const wordsOf = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError) ? e.message : "Zenyra Pipeline could not be reached. Try again.";
