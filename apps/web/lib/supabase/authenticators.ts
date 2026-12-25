import type { SupabaseClient } from "@supabase/supabase-js";

/** Every authenticator that works, newest first. */
export async function workingAuthenticators(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  return [...data.totp].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((f) => f.id);
}

/** Removes all but the newest. False when one is still there. */
export async function removeOldAuthenticators(supabase: SupabaseClient): Promise<boolean> {
  try {
    const [, ...old] = await workingAuthenticators(supabase);
    for (const factorId of old) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) return false;
    }
    await supabase.auth.refreshSession();
    return true;
  } catch {
    return false;
  }
}
