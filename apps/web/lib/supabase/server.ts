/**
 * Server Supabase client, reading and writing the session cookies.
 *
 * Publishable key only: a server component acts as the signed-in owner and is
 * subject to the same row level security as the browser.
 */

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./env.ts";

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // The middleware refreshes the session, so this is safe to ignore.
        }
      },
    },
  });
}

export type AssuranceLevel = "aal1" | "aal2" | null;

export interface SessionState {
  email: string | null;
  userId: string | null;
  signedInAt: string | null;
  currentLevel: AssuranceLevel;
  nextLevel: AssuranceLevel;
  /** True when a second factor is enrolled and this session has not used it. */
  needsSecondFactor: boolean;
  /** True when no verified factor exists yet, so one must be enrolled. */
  needsEnrolment: boolean;
  /** How many authenticators work. Two when a replacement was left halfway. */
  authenticators: number;
}

/**
 * Everything the layouts need to decide where to send someone, in one place so
 * the rule is stated once rather than re-derived per page.
 */
export async function readSession(): Promise<SessionState> {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return {
      email: null, userId: null, signedInAt: null, currentLevel: null, nextLevel: null,
      needsSecondFactor: false, needsEnrolment: false, authenticators: 0,
    };
  }

  const { data: aal } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const verified = (factors?.totp ?? []).filter((f) => f.status === "verified");

  return {
    email: user.email ?? null,
    userId: user.id,
    signedInAt: user.last_sign_in_at ?? null,
    currentLevel: (aal?.currentLevel ?? null) as AssuranceLevel,
    nextLevel: (aal?.nextLevel ?? null) as AssuranceLevel,
    needsSecondFactor:
      verified.length > 0 && aal?.currentLevel === "aal1" && aal?.nextLevel === "aal2",
    needsEnrolment: verified.length === 0,
    authenticators: verified.length,
  };
}
