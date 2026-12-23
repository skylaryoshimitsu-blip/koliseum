/**
 * Cron expressions in Asia/Manila time: minute, hour, day, month, weekday,
 * each `*`, a number, a range, a step or a comma list of those.
 */

/** Manila is UTC+8 all year; the Philippines has no daylight saving. */
const MANILA_OFFSET_MS = 8 * 60 * 60_000;
const MINUTE_MS = 60_000;
/** Far enough back to find a monthly schedule's last time. */
const LOOK_BACK_MINUTES = 32 * 24 * 60;

const LIMITS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]] as const;

/** The latest time at or before `now` that `cron` names, or null. */
export function lastOccurrence(cron: string, now: Date): Date | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`"${cron}" is not a five-field schedule`);
  const [minutes, hours, days, months, weekdays] = fields.map((f, i) => allowed(f, i)) as [
    Set<number>, Set<number>, Set<number>, Set<number>, Set<number>,
  ];
  // Cron's own rule: with both a day and a weekday given, either is enough.
  const eitherDay = fields[2] !== "*" && fields[4] !== "*";

  const latest = Math.floor((now.getTime() + MANILA_OFFSET_MS) / MINUTE_MS) * MINUTE_MS;
  for (let i = 0; i <= LOOK_BACK_MINUTES; i++) {
    const at = new Date(latest - i * MINUTE_MS);
    if (!minutes.has(at.getUTCMinutes()) || !hours.has(at.getUTCHours())) continue;
    if (!months.has(at.getUTCMonth() + 1)) continue;
    const day = days.has(at.getUTCDate());
    const weekday = weekdays.has(at.getUTCDay());
    if (eitherDay ? day || weekday : day && weekday) {
      return new Date(at.getTime() - MANILA_OFFSET_MS);
    }
  }
  return null;
}

function allowed(field: string, index: number): Set<number> {
  const [min, max] = LIMITS[index]!;
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`"${field}" is not a valid schedule field`);
    const step = match[3] === undefined ? 1 : Number(match[3]);
    const from = match[1] === undefined ? min : Number(match[1]);
    const to = match[2] !== undefined
      ? Number(match[2])
      : match[1] === undefined || match[3] !== undefined ? max : from;
    if (step < 1 || from < min || to > max || from > to) {
      throw new Error(`"${field}" is out of range`);
    }
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return out;
}
