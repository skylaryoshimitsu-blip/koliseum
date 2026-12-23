/**
 * The nightly database check: reads Supabase's advisors for every running
 * database and reports only what changed since the last check.
 *
 * Read-only towards every database; what is open is kept in Koliseum's own
 * `database_warnings`, which project health and Home read.
 */

import { SupabaseAdapter } from "../../adapters/impl/supabase.ts";
import type { DatabaseWarning, Resource } from "../../types.ts";
import type { ActionContext, ActionResult } from "./actions.ts";
import { groupBy, plural } from "./words.ts";

const LOOKUP_TIMEOUT_MS = 40_000;
/** Kinds of warning named in the one-line post; Home lists every new one. */
const MAX_NAMED = 4;

interface Named { database: string; warning: DatabaseWarning }

export async function databaseCheck({ store, now, secret }: ActionContext): Promise<ActionResult> {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const added: Named[] = [];
  const cleared: Named[] = [];
  const unread: string[] = [];
  let checked = 0, first = 0, open = 0, paused = 0;

  const check = async (adapter: SupabaseAdapter, database: Resource) => {
    const findings = (await adapter.getAdvisors(database.externalId, signal)).filter((f) => f.level !== "info");
    const before = new Map((await store.listDatabaseWarnings(database.id)).map((w) => [w.key, w]));
    // Rows no check has confirmed are only a starting point, not a comparison.
    const isFirst = before.size > 0 && [...before.values()].every((w) => w.checkedAt === null);
    const at = now.toISOString();
    const current = new Map(findings.map((f): [string, DatabaseWarning] => [f.key, {
      resourceId: database.id, key: f.key, category: f.category, title: f.title,
      severity: f.level === "error" ? "critical" : "warning",
      newAt: before.has(f.key) ? before.get(f.key)!.newAt : isFirst ? null : at,
      checkedAt: at,
    }]));
    await store.replaceDatabaseWarnings(database.id, [...current.values()], at);

    checked++;
    open += current.size;
    if (isFirst) { first++; return; }
    const name = (warning: DatabaseWarning) => ({ database: database.name, warning });
    added.push(...[...current.values()].filter((w) => !before.has(w.key)).map(name));
    cleared.push(...[...before.values()].filter((w) => !current.has(w.key)).map(name));
  };

  const connections = (await store.listConnections()).filter((c) => c.provider === "supabase");
  await Promise.all(connections.map(async (connection) => {
    const databases = (await store.listResources(connection.id)).filter((r) => !r.hidden && !r.archived);
    if (databases.length === 0) return;
    try {
      const token = secret(connection.secretName);
      if (!token) throw new Error("no token");
      const adapter = new SupabaseAdapter({ token });
      const running = new Set((await adapter.listProjects(signal))
        .filter((p) => p.status === "active_healthy").map((p) => p.externalId));
      await Promise.all(databases.map(async (database) => {
        if (!running.has(database.externalId)) { paused++; return; }
        await check(adapter, database).catch(() => unread.push(database.name));
      }));
    } catch {
      unread.push(...databases.map((d) => d.name));
    }
  }));

  if (checked === 0 && unread.length > 0) throw new Error(`could not read ${unread.sort().join(", ")}`);
  return {
    summary: [
      ...(added.length > 0 ? [`${added.length} new: ${named(added)}`] : []),
      ...(cleared.length > 0 ? [`${cleared.length} cleared: ${named(cleared)}`] : []),
      ...(first > 0 ? [`First check of ${plural(first, "database")}`] : []),
      ...(added.length + cleared.length + first === 0 ? ["No changes"] : []),
      `${plural(open, "open warning")} in ${plural(checked, "database")}`,
      ...(paused > 0 ? [`${paused} not running, so not checked`] : []),
      ...(unread.length > 0 ? [`could not read ${unread.sort().join(", ")}`] : []),
    ].join(" · "),
  };
}

/** "Shop: RLS Disabled in Public (2), Blog: Extension in Public", critical ones first. */
function named(warnings: Named[]): string {
  const kinds = [...groupBy(warnings, ({ database, warning }) => `${database}: ${warning.title}`)]
    .sort(([a, x], [b, y]) => rank(x) - rank(y) || a.localeCompare(b))
    .map(([kind, all]) => (all.length > 1 ? `${kind} (${all.length})` : kind));
  const more = kinds.length - MAX_NAMED;
  return kinds.slice(0, MAX_NAMED).join(", ") + (more > 0 ? ` and ${plural(more, "more kind")}` : "");
}

function rank(warnings: Named[]): number {
  return warnings[0]!.warning.severity === "critical" ? 0 : 1;
}
