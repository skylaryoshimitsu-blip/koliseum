/** The database warnings Home shows, new or marked safe, grouped by database and kind. */

import type { DatabaseWarning, Resource } from "../types.ts";

/** A new warning stays on Home this long, or until a check finds it cleared. */
export const NEW_WARNING_DAYS = 7;

export interface WarningGroup {
  database: string;
  title: string;
  critical: boolean;
  count: number;
  /** The rows behind the group, which is what Mark as safe and Take back act on. */
  ids: string[];
  newAt: string;
  /** The database's own advisor page, which names each table or function. */
  url: string;
}

export function newWarnings(warnings: DatabaseWarning[], resources: Resource[]): WarningGroup[] {
  return grouped(warnings.filter((w) => !w.safeAt), resources);
}

/** Every open warning the owner marked safe, however long ago it was new. */
export function safeWarnings(warnings: DatabaseWarning[], resources: Resource[]): WarningGroup[] {
  return grouped(warnings.filter((w) => w.safeAt), resources);
}

function grouped(warnings: DatabaseWarning[], resources: Resource[]): WarningGroup[] {
  const groups = new Map<string, WarningGroup>();
  for (const w of warnings) {
    const database = resources.find((r) => r.id === w.resourceId);
    if (w.newAt === null || !database || database.hidden) continue;
    const key = `${w.resourceId}:${w.category}:${w.title}`;
    const group = groups.get(key);
    if (group) {
      group.count++;
      if (w.id) group.ids.push(w.id);
      if (Date.parse(w.newAt) > Date.parse(group.newAt)) group.newAt = w.newAt;
    } else {
      groups.set(key, {
        database: database.name, title: w.title, critical: w.severity === "critical", count: 1, ids: w.id ? [w.id] : [], newAt: w.newAt,
        url: `https://supabase.com/dashboard/project/${database.externalId}/advisors/${w.category}`,
      });
    }
  }
  return [...groups.values()].sort((a, b) =>
    Number(b.critical) - Number(a.critical) || Date.parse(b.newAt) - Date.parse(a.newAt) ||
    a.database.localeCompare(b.database) || a.title.localeCompare(b.title));
}
