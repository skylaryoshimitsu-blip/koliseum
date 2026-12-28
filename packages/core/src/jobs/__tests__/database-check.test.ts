import { afterEach, describe, expect, it, vi } from "vitest";
import type { Notification } from "../../adapters/notifications.ts";
import type { DatabaseWarning } from "../../types.ts";
import { newWarnings, safeWarnings } from "../../view/warnings.ts";
import { runAutomations } from "../automations/run-automations.ts";
import { connection, FakeStore, resource } from "./fake-store.ts";

// 2:03 AM in Manila, two nights running.
const NIGHT_1 = new Date("2026-12-23T18:03:00.000Z");
const NIGHT_2 = new Date("2026-12-24T18:03:00.000Z");

const lint = (key: string, title: string, level = "WARN") => ({ name: title, title, level, cache_key: key, detail: key });
const RLS = (table: string) => lint(`rls_${table}`, "RLS Disabled in Public", "ERROR");
const EXT = lint("ext_pg_net", "Extension in Public");
const seeded = (over: Partial<DatabaseWarning> = {}): DatabaseWarning => ({
  resourceId: "shop", key: "old", category: "security", severity: "critical",
  title: "RLS Disabled in Public", newAt: null, checkedAt: null, ...over,
});

/** `lints[ref]` is what Supabase answers: a list, or null to fail the read. */
function setup(lints: Record<string, unknown[] | null>, statuses: Record<string, string> = {}) {
  const store = new FakeStore();
  store.connections = [connection({ id: "c1", provider: "supabase", secretName: "SB", status: "ok" })];
  store.resources = Object.keys(lints).map((ref) =>
    resource({ id: ref, provider: "supabase", externalId: ref, name: ref[0]!.toUpperCase() + ref.slice(1), projectId: "p1" }));
  store.automations = [{
    id: "a1", name: "Nightly database check", trigger: { kind: "schedule", cron: "0 2 * * *" }, action: "database.check",
    gate: "none", notify: "both", enabled: true, enabledAt: "2026-12-20T00:00:00Z", probationUntil: "2026-12-21T00:00:00Z",
  }];
  const sent: Notification[] = [];
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(init.method!);
    if (url.endsWith("/v1/projects")) {
      return Response.json(Object.keys(lints).map((ref) => ({ ref, name: ref, status: statuses[ref] ?? "ACTIVE_HEALTHY" })));
    }
    const [, ref, kind] = /projects\/([^/]+)\/advisors\/(\w+)/.exec(url)!;
    const list = lints[ref!];
    if (!list) return new Response("", { status: 500 });
    return Response.json({ lints: kind === "security" ? list : [] });
  });
  const run = async (now: Date) => {
    await runAutomations({
      store, now, secret: () => "token",
      notifier: { send: async (n) => { sent.push(n); return { delivered: true, externalId: "1", error: null }; } },
    });
    return store.runs.at(-1)!;
  };
  return { store, sent, calls, lints, run };
}
afterEach(() => vi.unstubAllGlobals());

describe("nightly database check", () => {
  it("records what is there on the first check without calling it new", async () => {
    const { store, sent, calls, run } = setup({ shop: [RLS("a"), RLS("b"), lint("i", "Unindexed", "INFO")] });
    store.warnings = [seeded()];
    expect((await run(NIGHT_1)).summary).toBe("First check of 1 database · 2 open warnings in 1 database");
    expect(store.warnings.map((w) => [w.key, w.severity, w.newAt])).toEqual([
      ["security:rls_a", "critical", null], ["security:rls_b", "critical", null],
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ target: { channel: "logs" }, title: "Nightly database check" });
    expect(new Set(calls)).toEqual(new Set(["GET"]));
  });

  it("names each new and cleared warning, even a second one of the same kind", async () => {
    const { store, lints, run } = setup({ shop: [RLS("a"), EXT] });
    store.warnings = [seeded()];
    await run(NIGHT_1);
    lints["shop"] = [RLS("a"), RLS("b"), RLS("c")];
    expect((await run(NIGHT_2)).summary).toBe(
      "2 new: Shop: RLS Disabled in Public (2) · 1 cleared: Shop: Extension in Public · 3 open warnings in 1 database",
    );
    expect(newWarnings(store.warnings, store.resources)).toEqual([{
      database: "Shop", title: "RLS Disabled in Public", critical: true, count: 2, ids: ["shop:security:rls_b", "shop:security:rls_c"], newAt: NIGHT_2.toISOString(),
      url: "https://supabase.com/dashboard/project/shop/advisors/security",
    }]);
  });

  it("says so when nothing changed, and keeps the day a warning was new", async () => {
    const { store, run } = setup({ shop: [EXT] });
    expect((await run(NIGHT_1)).summary).toBe("1 new: Shop: Extension in Public · 1 open warning in 1 database");
    expect((await run(NIGHT_2)).summary).toBe("No changes · 1 open warning in 1 database");
    expect(store.warnings[0]).toMatchObject({ newAt: NIGHT_1.toISOString(), checkedAt: NIGHT_2.toISOString() });
  });

  it("keeps a mark as safe while the warning is open, and shows a new one of the same kind", async () => {
    const { store, lints, run } = setup({ shop: [RLS("a")] });
    await run(NIGHT_1);
    store.warnings[0]!.safeAt = NIGHT_1.toISOString();
    lints["shop"] = [RLS("a"), RLS("b")];
    await run(NIGHT_2);
    expect(newWarnings(store.warnings, store.resources).map((g) => g.ids)).toEqual([["shop:security:rls_b"]]);
    expect(safeWarnings(store.warnings, store.resources).map((g) => g.ids)).toEqual([["shop:security:rls_a"]]);
    lints["shop"] = [RLS("b")];
    await run(new Date("2026-12-25T18:03:00.000Z"));
    expect(safeWarnings(store.warnings, store.resources)).toEqual([]);
  });

  it("clears the last warning of a database", async () => {
    const { store, lints, run } = setup({ shop: [EXT] });
    await run(NIGHT_1);
    lints["shop"] = [];
    expect((await run(NIGHT_2)).summary).toBe("1 cleared: Shop: Extension in Public · 0 open warnings in 1 database");
    expect(store.warnings).toEqual([]);
  });

  it("leaves a paused or unreadable database's warnings as they were", async () => {
    const { store, run } = setup({ shop: [EXT], blog: null, attic: [] }, { attic: "INACTIVE" });
    const kept = [seeded({ resourceId: "blog" }), seeded({ resourceId: "attic" })];
    store.warnings = [...kept];
    const { status, summary } = await run(NIGHT_1);
    expect(status).toBe("succeeded");
    expect(summary).toContain("1 open warning in 1 database · 1 not running, so not checked · could not read Blog");
    expect(store.warnings).toEqual(expect.arrayContaining(kept));
  });

  it("fails when no database could be read", async () => {
    const { run } = setup({ shop: null });
    expect(await run(NIGHT_1)).toMatchObject({ status: "failed", summary: "Failed: could not read Shop" });
  });

  it("names a few kinds, critical ones first, and counts the rest", async () => {
    const { run } = setup({ shop: [..."abcde"].map((k) => lint(k, `Kind ${k}`)).concat(RLS("z")) });
    expect((await run(NIGHT_1)).summary).toBe(
      "6 new: Shop: RLS Disabled in Public, Shop: Kind a, Shop: Kind b, Shop: Kind c and 2 more kinds · 6 open warnings in 1 database",
    );
  });
});
