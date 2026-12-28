/**
 * Where an alert leads, worked out when it is opened: something decided or dealt with
 * since is somewhere else than when the alert was raised.
 *
 * A `#at-…` is the item on that page: the page scrolls to it and marks it.
 */

import type { createClient } from "./supabase/server.ts";

export interface OpenedAlert { title: string; body: string; href: string; key: string | null }

export async function alertTarget(supabase: Awaited<ReturnType<typeof createClient>>, alert: OpenedAlert): Promise<string> {
  const { href, key } = alert;
  // "approval:<id>", "run:<id>": what raised it.
  const [about, id] = key ? [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)] : [null, ""];

  if (about === "approval") {
    const { data } = await supabase.from("approvals").select("decision, task_id, run_id").eq("id", id).maybeSingle();
    if (data?.decision === "pending") return `/#at-${id}`;
    if (data?.decision === "approved" && data.task_id) return `/tasks/${id}`;
    return data?.run_id ? run(data.run_id as string) : "/#waiting";
  }

  if (about === "finished" && href === "/runs") {
    const { data } = await supabase.from("runs").select("id").eq("claude_session_id", id)
      .order("started_at", { ascending: false }).limit(1).maybeSingle();
    return data ? run(data.id as string) : href;
  }

  if (about === "run") {
    if (href.startsWith("/reports")) return `/reports?open=${id}#at-${id}`;
    if (href === "/settings/automations") {
      const { data } = await supabase.from("runs").select("automation_id").eq("id", id).maybeSingle();
      return data?.automation_id ? `${href}#at-${data.automation_id}` : href;
    }
    // The engine check: a connection that stopped comes first, since it hides everything behind it.
    const syncing = /^(\d+) of (\d+) connections/.exec(alert.body);
    if (syncing && syncing[1] !== syncing[2]) return "/settings#at-connections";
    const { data } = await supabase.from("projects").select("id").eq("health", "failing").eq("hidden", false).limit(2);
    return data?.length === 1 ? `/projects/${data[0]!.id}` : href;
  }

  if (about === "notice") {
    if (href.startsWith("/reports")) return `/reports?open=${id}#at-${id}`;
    if (href === "/log") return `/log?open=${id}#at-${id}`;
    const { data } = await supabase.from("notices").select("body").eq("id", id).maybeSingle();
    const pull = /\/pull\/(\d+)/.exec((data?.body as string | undefined) ?? "")?.[1];
    return pull ? `/#at-lesson-${pull}` : href;
  }

  // A database warning is on Home for as long as it is new.
  const project = /^\/projects\/([0-9a-f-]{36})$/.exec(href)?.[1];
  if (key === null && project) {
    const { data } = await supabase.from("database_warnings").select("key, resources!inner(project_id)")
      .eq("severity", "critical").not("new_at", "is", null).is("safe_at", null).eq("resources.project_id", project).limit(1);
    if (data?.length) return "/#at-warnings";
  }
  return href;
}

const run = (id: string) => `/runs?open=${id}#at-${id}`;
