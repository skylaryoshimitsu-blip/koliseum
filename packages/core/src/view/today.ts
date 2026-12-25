/** What the Today card on Home shows. Days start at midnight in Manila. */

import type { AgentRow } from "../chat/types.ts";

/** Manila is UTC+8 all year; the Philippines has no daylight saving. */
const OFFSET = 8 * 3_600_000;
const DAY = 86_400_000;

/** When the day `now` falls in started. */
export function manilaDayStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() + OFFSET) / DAY) * DAY - OFFSET);
}

export interface TodayTask {
  id: string;
  title: string;
  status: string;
  updated_at: string;
  project: string | null;
  /** The approval of its spec, which is the task's page. */
  approval_id: string | null;
}

export type ScheduledAgent = Pick<AgentRow, "id" | "name" | "project" | "paused" | "next_run_at" | "waiting_approval_id">;

export interface TodayView {
  /** Agent jobs still to come today, soonest first. */
  due: ScheduledAgent[];
  working: TodayTask[];
  /** Newest first. */
  finished: TodayTask[];
  /** The first job after today, or null. */
  next: ScheduledAgent | null;
}

export function todayView(agents: ScheduledAgent[], tasks: TodayTask[], now: Date): TodayView {
  const start = manilaDayStart(now).getTime();
  // A job that waits for approval is under "Waiting on you" already.
  const planned = agents
    .filter((a) => !a.paused && a.next_run_at !== null && a.waiting_approval_id === null)
    .sort((a, b) => Date.parse(a.next_run_at!) - Date.parse(b.next_run_at!));
  const today = (a: ScheduledAgent) => Date.parse(a.next_run_at!) < start + DAY;
  return {
    due: planned.filter(today),
    working: tasks.filter((t) => t.status === "in_progress"),
    finished: tasks
      .filter((t) => t.status === "done" && Date.parse(t.updated_at) >= start)
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
    next: planned.find((a) => !today(a)) ?? null,
  };
}
