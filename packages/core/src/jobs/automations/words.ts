/** Small helpers shared by the automations' posts. */

/** "Wed, Dec 23, 8:00 AM", in Manila. */
export function manila(at: string): string {
  return new Date(at).toLocaleString("en-US", {
    timeZone: "Asia/Manila", weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit",
  }).replace(/\u202f/g, " ");
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}
