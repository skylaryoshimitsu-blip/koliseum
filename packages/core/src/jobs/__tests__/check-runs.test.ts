import { describe, expect, it } from "vitest";
import { checkRuns } from "../check-runs.ts";
import { PostgrestStore } from "../../store/postgrest.ts";

const NOW = new Date("2026-12-22T16:00:00.000Z");

describe("checkRuns", () => {
  it("marks runs with no update for two hours, and only running ones", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const store = new PostgrestStore({
      url: "https://db.example",
      serviceKey: "test",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init: init ?? {} });
        return new Response(JSON.stringify([{ id: "a" }, { id: "b" }]));
      },
    });

    expect(await checkRuns({ store, now: NOW })).toBe(2);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/rest/v1/runs");
    expect(url.searchParams.get("status")).toBe("eq.running");
    expect(url.searchParams.get("last_seen_at")).toBe("lt.2026-12-22T14:00:00.000Z");
    expect(calls[0]!.init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ status: "stale" });
  });
});
