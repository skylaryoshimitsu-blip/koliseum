"use server";

/**
 * Server actions the dashboard calls. They run as the signed-in owner, so the
 * database's own rules (RLS, and the is_owner() check inside decide_approval)
 * are what actually authorise the write — not anything on the client.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server.ts";

export async function decideApproval(
  approvalId: string,
  decision: "approved" | "rejected",
): Promise<{ ok: boolean; changed?: boolean; error?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("decide_approval", {
    approval_id: approvalId,
    new_decision: decision,
    from_where: "web",
  });
  if (error) {
    return { ok: false, error: error.message };
  }
  // data is true when a pending gate was settled, false when there was nothing
  // to decide (already settled, or not the owner).
  revalidatePath("/");
  return { ok: true, changed: data === true };
}

export async function setAutomationEnabled(
  automationId: string,
  on: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_automation_enabled", {
    automation_id: automationId,
    turn_on: on,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/automations");
  return { ok: true };
}

/** Starts the run; the page shows its result when the engine has finished it. */
export async function runAutomation(
  automationId: string,
): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("run_automation", { automation_id: automationId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/automations");
  return { ok: true };
}

/** Ends a reply early; what was written so far is kept. */
export async function stopReply(messageId: string): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("stop_chat_reply", { message: messageId });
  return error ? { ok: false, error: error.message } : { ok: true };
}
