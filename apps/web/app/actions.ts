"use server";

/**
 * Server actions the dashboard calls. They run as the signed-in owner, so the
 * database's own rules (RLS, and the is_owner() check inside decide_approval)
 * are what actually authorise the write — not anything on the client.
 */

import { revalidatePath } from "next/cache";
import type { NoticeKind } from "@koliseum/core";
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
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_automation_enabled", {
    automation_id: automationId,
    turn_on: on,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings/automations");
  return { ok: true };
}

/** Starts the run; the page shows its result when the engine has finished it. */
export async function runAutomation(
  automationId: string,
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("run_automation", { automation_id: automationId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings/automations");
  return { ok: true };
}

/** Ends a reply early; what was written so far is kept. */
export async function stopReply(messageId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("stop_chat_reply", { message: messageId });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  /** No answer came, so it may still go through. */
  slow?: boolean;
}

/** What to say when a tap that can start an agent did not come back with a yes. */
function startFailed({ error, status }: { error: { message: string; code?: string } | null; status: number }): ActionResult | null {
  if (!error) return null;
  // The database gave up on it, or never got to it.
  if (["57014", "PGRST003"].includes(error.code ?? "")) {
    return { ok: false, error: "Koliseum was too busy, so nothing was done. Try again in a minute." };
  }
  // Only the way there gave up. The database may still get to it.
  if (!error.code && (status === 0 || status >= 500)) return { ok: false, slow: true };
  return { ok: false, error: error.message };
}

/** Files a chat under a project, or none, with its tags. */
export async function organiseChat(chat: string, project: string | null, tags: string[]): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("organise_chat", { conversation: chat, project, tags });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Puts chats in a chat project, or in none. */
export async function moveChats(chats: string[], project: string | null): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("move_chats", { chats, project });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Deletes a chat for good, then its files. What it cost still counts for the month. */
export async function deleteChat(chat: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_chat", { chat });
  if (error) return { ok: false, error: error.message };
  const files = data as string[];
  if (files.length > 0) {
    const removed = await supabase.storage.from("chat-files").remove(files);
    if (removed.error) return { ok: false, error: "The chat is deleted, but its files could not be. They stay private." };
  }
  return { ok: true };
}

/** Makes a chat project, or renames the one given. */
export async function saveChatProject(name: string, project: string | null): Promise<ActionResult & { id?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_chat_project", { name, project });
  return error ? { ok: false, error: error.message } : { ok: true, id: data as string };
}

/** Its chats are kept, without a project. */
export async function deleteChatProject(project: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_chat_project", { project });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Leaves a project off Home, the Projects page and the menus, or puts it back. */
export async function setProjectHidden(project: string, hidden: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("projects").update({ hidden }).eq("id", project).select("id");
  if (error) return { ok: false, error: error.message };
  return data.length > 0 ? { ok: true } : { ok: false, error: "That project no longer exists." };
}

/** Deletes a project from Koliseum only. */
export async function deleteProject(project: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_project", { project });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Adds the project's context to a chat, takes a fresh copy, or removes it. */
export async function setChatContext(chat: string, include: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_chat_context", { conversation: chat, include });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Makes a task from a reply and raises its spec gate on Home. */
export async function sendAsSpec(messageId: string, title: string, spec: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("send_chat_as_spec", { message: messageId, title, spec });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/");
  return { ok: true };
}

/** Does what a card under a reply says. The database settles a card only once. */
export async function confirmChatAction(cardId: string, start = false): Promise<ActionResult> {
  const supabase = await createClient();
  const failed = startFailed(await supabase.rpc("confirm_chat_action", { action: cardId, start }));
  if (failed) return failed;
  revalidatePath("/");
  revalidatePath("/settings/automations");
  return { ok: true };
}

/** Sends the brief on a card, as it is on the page, to the researcher. The database checks the limit. */
export async function startResearch(cardId: string, brief: string, model: string, limitUsd: number): Promise<ActionResult> {
  const supabase = await createClient();
  const failed = startFailed(await supabase.rpc("start_research", { action: cardId, brief, model, limit_usd: limitUsd }));
  if (failed) return failed;
  revalidatePath("/");
  return { ok: true };
}

/** Has the researcher write up what it has read so far. */
export async function stopResearch(id: string): Promise<ActionResult> {
  const supabase = await createClient();
  return startFailed(await supabase.rpc("stop_research", { research: id })) ?? { ok: true };
}

/** Starts an agent on an approved spec. The database refuses a second one. */
export async function startAgent(approvalId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const failed = startFailed(await supabase.rpc("start_agent", { approval: approvalId }));
  if (failed) return failed;
  revalidatePath("/");
  return { ok: true };
}

/** Asks the agent on a task to stop. It does so after the action it is in the middle of. */
export async function stopAgent(approvalId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("stop_agent", { approval: approvalId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/");
  return { ok: true };
}

/** Sends a pull request back: a new agent carries on with it. */
export async function requestChanges(approvalId: string, url: string, changes: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_changes", { approval: approvalId, url, changes });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/");
  return { ok: true };
}

/** Something about a stored tap on Go live: take it back, don't wait for its time, or try again from where it stopped. */
export async function changeGoLive(goLive: string, how: "cancel_go_live" | "go_live_now" | "retry_go_live"): Promise<ActionResult> {
  if (!["cancel_go_live", "go_live_now", "retry_go_live"].includes(how)) return { ok: false };
  const supabase = await createClient();
  const { error } = await supabase.rpc(how, { go_live: goLive });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** After a check of what is live: look again, or take it as it is. */
export async function settleLive(goLive: string, how: "check_go_live_again" | "accept_go_live"): Promise<ActionResult> {
  if (!["check_go_live_again", "accept_go_live"].includes(how)) return { ok: false };
  const supabase = await createClient();
  const { error } = await supabase.rpc(how, { go_live: goLive });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Gives what stopped it, or what a check found, to an agent; says which task that agent works on. */
export async function fixGoLive(goLive: string, live = false): Promise<ActionResult & { task?: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(live ? "fix_live" : "fix_go_live", { go_live: goLive });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/");
  return { ok: true, task: data as string };
}

/** Makes an agent, or changes the one given. */
export async function saveAgent(
  agentId: string | null, name: string, job: string, project: string, day: number | null, hour: number | null,
  setup: string | null,
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_agent", { name, job, project, agent: agentId, day, hour, setup });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/agents");
  return { ok: true };
}

export async function addAgentSetup(name: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("add_agent_setup", { name });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/agents");
  return { ok: true };
}

export async function removeAgentSetup(setup: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_agent_setup", { setup });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/agents");
  return { ok: true };
}

export async function setAgentPaused(agentId: string, paused: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_agent_paused", { agent: agentId, paused });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/agents");
  return { ok: true };
}

/** Marks database warnings safe, or takes the mark back. */
export async function setWarningsSafe(warnings: string[], safe: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_warnings_safe", { warnings, safe });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/");
  return { ok: true };
}

/** The owner has dealt with what an agent in Claude was waiting for, or with one that went wrong. */
export async function handleClaudeAgent(agent: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("handle_claude_agent", { agent });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/agents");
  revalidatePath("/");
  return { ok: true };
}

/** Approves an agent's waiting job and starts it. When it cannot start, it keeps waiting. */
export async function approveAgentJob(approvalId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const failed = startFailed(await supabase.rpc("approve_agent_job", { approval: approvalId }));
  if (failed) return failed;
  revalidatePath("/");
  revalidatePath("/agents");
  return { ok: true };
}

/** Gives an agent its job now: makes the task, approved, and starts the session. */
export async function runAgent(agentId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const failed = startFailed(await supabase.rpc("run_agent", { agent: agentId }));
  if (failed) return failed;
  revalidatePath("/");
  revalidatePath("/agents");
  return { ok: true };
}

/** Puts a card away without doing anything. */
export async function dismissChatAction(cardId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_chat_action", { action: cardId });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Saves the settings given and leaves the others alone. */
export async function saveSettings(change: { cap?: number; model?: string; name?: string }): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_settings", change);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Asks for the approval that starts the fix of a failed deploy. */
export async function askForFix(task: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("ask_for_fix", { task });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function switchDiscord(kind: NoticeKind, send: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("switch_discord", { kind, send });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings");
  return { ok: true };
}

export async function switchAlert(kind: NoticeKind, show: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("switch_alert", { kind, show });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings");
  return { ok: true };
}

export async function readAlerts(): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("read_alerts");
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function savePushDevice(
  device: { endpoint: string; p256dh: string; auth: string; label: string },
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_push_device", device);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings");
  return { ok: true };
}

export async function removePushDevice(device: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_push_device", { device });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/settings");
  return { ok: true };
}

export async function showChatModel(model: string, shown: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("show_chat_model", { model, shown });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/", "layout");
  return { ok: true };
}
