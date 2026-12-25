import { describe, expect, it } from "vitest";
import { manilaDayStart, todayView, type ScheduledAgent, type TodayTask } from "../today.ts";

// 25 December, 1:30 PM in Manila.
const now = new Date("2026-12-25T05:30:00Z");

const agent = (over: Partial<ScheduledAgent>): ScheduledAgent => ({
  id: "a", name: "Maintenance", project: "Pipeline", paused: false, next_run_at: null, waiting_approval_id: null, ...over,
});
const task = (over: Partial<TodayTask>): TodayTask => ({
  id: "t", title: "Fix it", status: "done", updated_at: "2026-12-25T01:00:00Z", project: null, approval_id: null, ...over,
});

describe("manilaDayStart", () => {
  it("is midnight in Manila, on either side of it", () => {
    expect(manilaDayStart(now).toISOString()).toBe("2026-12-24T16:00:00.000Z");
    expect(manilaDayStart(new Date("2026-12-24T15:59:59Z")).toISOString()).toBe("2026-12-23T16:00:00.000Z");
    expect(manilaDayStart(new Date("2026-12-24T16:00:00Z")).toISOString()).toBe("2026-12-24T16:00:00.000Z");
  });
});

describe("todayView", () => {
  it("splits agent jobs into today's and the next one after", () => {
    const view = todayView([
      agent({ id: "later", next_run_at: "2026-12-31T14:00:00Z" }),
      agent({ id: "midnight", next_run_at: "2026-12-25T16:00:00Z" }),
      agent({ id: "tonight", next_run_at: "2026-12-25T14:00:00Z" }),
      agent({ id: "soon", next_run_at: "2026-12-25T06:00:00Z" }),
    ], [], now);
    expect(view.due.map((a) => a.id)).toEqual(["soon", "tonight"]);
    expect(view.next?.id).toBe("midnight");
  });

  it("leaves out agents that are paused, have no schedule, or already wait for approval", () => {
    const at = "2026-12-25T14:00:00Z";
    const view = todayView([
      agent({ next_run_at: at, paused: true }), agent({}), agent({ next_run_at: at, waiting_approval_id: "g" }),
    ], [], now);
    expect(view.due).toEqual([]);
    expect(view.next).toBeNull();
  });

  it("shows work in progress whenever it began, and only what finished today", () => {
    const view = todayView([], [
      task({ id: "yesterday", updated_at: "2026-12-24T15:59:00Z" }),
      task({ id: "early", updated_at: "2026-12-24T16:01:00Z" }),
      task({ id: "late" }),
      task({ id: "old work", status: "in_progress", updated_at: "2026-12-20T00:00:00Z" }),
      task({ id: "cancelled", status: "cancelled" }),
    ], now);
    expect(view.finished.map((t) => t.id)).toEqual(["late", "early"]);
    expect(view.working.map((t) => t.id)).toEqual(["old work"]);
  });
});
