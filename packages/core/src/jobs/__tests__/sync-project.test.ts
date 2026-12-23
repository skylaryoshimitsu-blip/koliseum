import { describe, expect, it } from "vitest";
import { shouldDetail, syncProject } from "../sync-project.ts";
import { AdapterAuthError } from "../../adapters/impl/http.ts";
import { connection, event, FakeStore, resource } from "./fake-store.ts";
import type { Event, Resource } from "../../types.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

/** Minimal stand-in for a code-hosting adapter. */
function adapterWith(opts: {
  repos?: { externalId: string; name: string; lastActivityAt?: string | null }[];
  events?: Event[];
  listThrows?: unknown;
  collectThrows?: Record<string, unknown>;
}) {
  const collected: string[] = [];
  return {
    collected,
    adapter: {
      id: "github",
      async verify() { return true; },
      async listRepositories() {
        if (opts.listThrows) throw opts.listThrows;
        return (opts.repos ?? []).map((r) => ({
          externalId: r.externalId, fullName: r.name, defaultBranch: "main",
          private: false, archived: false, url: null as unknown as string,
          pushedAt: r.lastActivityAt ?? NOW.toISOString(),
        }));
      },
      async listOpenPullRequests() { return []; },
      async listChecks() { return []; },
      toResources(repos: { externalId: string; fullName: string; pushedAt: string | null }[], connectionId: string): Resource[] {
        return repos.map((r) => ({
          id: "", connectionId, provider: "github" as const, externalId: r.externalId,
          name: r.fullName, url: null, projectId: null, hidden: false,
          archived: false, lastActivityAt: r.pushedAt,
        }));
      },
      async collectEvents(r: Resource) {
        collected.push(r.externalId);
        const boom = opts.collectThrows?.[r.externalId];
        if (boom) throw boom;
        return opts.events ?? [];
      },
    },
  };
}

describe("syncProject — discovery", () => {
  it("upserts discovered resources and archives ones gone from the account", async () => {
    const store = new FakeStore();
    store.resources.push(resource({ id: "res_old", externalId: "99", name: "owner/gone" }));

    const { adapter } = adapterWith({ repos: [{ externalId: "1", name: "owner/repo" }] });
    const result = await syncProject({
      connection: connection(), adapter, store, quietAfterDays: 90, now: NOW,
    });

    expect(result.discovered).toBe(1);
    expect(result.archived).toBe(1);
    expect(store.resources.find((r) => r.id === "res_old")!.archived).toBe(true);
    expect(result.error).toBeNull();
    expect(result.status).toBe("ok");
  });

  it("marks the connection ok with last_ok_at on success", async () => {
    const store = new FakeStore();
    const { adapter } = adapterWith({ repos: [{ externalId: "1", name: "owner/repo" }] });
    await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    expect(store.connectionPatches).toContainEqual({
      id: "c1", status: "ok", lastOkAt: NOW.toISOString(),
    });
  });

  it("records sync_state even when nothing was found", async () => {
    const store = new FakeStore();
    const { adapter } = adapterWith({ repos: [] });
    await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    const state = store.syncStates.get("c1")!;
    expect(state.lastSyncedAt).toBe(NOW.toISOString());
    expect(state.lastError).toBeNull();
  });
});

describe("syncProject — events are deduplicated", () => {
  it("inserts once when the same event is seen on two runs", async () => {
    const store = new FakeStore();
    const dup = event({ externalId: "github:commit:1:abc" });
    const { adapter } = adapterWith({ repos: [{ externalId: "1", name: "owner/repo" }], events: [dup] });

    const first = await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });
    const second = await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    expect(first.eventsInserted).toBe(1);
    expect(second.eventsInserted).toBe(0);   // unique (source, external_id)
    expect(store.offered).toHaveLength(2);   // offered twice, stored once
  });
});

describe("syncProject — quiet resources", () => {
  it("details an active resource on every run", () => {
    const active = resource({ lastActivityAt: new Date(NOW.getTime() - DAY).toISOString() });
    expect(shouldDetail(active, new Date(NOW.getTime() - 60_000).toISOString(), 90, NOW)).toBe(true);
  });

  it("skips a quiet resource already detailed within the day", () => {
    const quiet = resource({ lastActivityAt: new Date(NOW.getTime() - 200 * DAY).toISOString() });
    const anHourAgo = new Date(NOW.getTime() - 60 * 60 * 1000).toISOString();
    expect(shouldDetail(quiet, anHourAgo, 90, NOW)).toBe(false);
  });

  it("details a quiet resource once the day has passed", () => {
    const quiet = resource({ lastActivityAt: new Date(NOW.getTime() - 200 * DAY).toISOString() });
    const yesterday = new Date(NOW.getTime() - DAY - 1000).toISOString();
    expect(shouldDetail(quiet, yesterday, 90, NOW)).toBe(true);
  });

  it("details a resource that has never been detailed", () => {
    const quiet = resource({ lastActivityAt: null });
    expect(shouldDetail(quiet, undefined, 90, NOW)).toBe(true);
  });

  it("details a Vercel project on every run, though Vercel reports no last activity", () => {
    const vercel = resource({ provider: "vercel", lastActivityAt: null });
    expect(shouldDetail(vercel, new Date(NOW.getTime() - 60_000).toISOString(), 90, NOW)).toBe(true);
  });

  it("skips the quiet one and keeps the active one in a real run", async () => {
    const store = new FakeStore();
    store.syncStates.set("c1", {
      connectionId: "c1", lastSyncedAt: null, lastError: null,
      cursor: { detailedAt: { "2": new Date(NOW.getTime() - 60_000).toISOString() } },
    });
    const { adapter, collected } = adapterWith({
      repos: [
        { externalId: "1", name: "owner/active", lastActivityAt: NOW.toISOString() },
        { externalId: "2", name: "owner/quiet", lastActivityAt: new Date(NOW.getTime() - 200 * DAY).toISOString() },
      ],
    });

    const result = await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    expect(collected).toEqual(["1"]);
    expect(result.detailed).toBe(1);
    expect(result.skippedQuiet).toBe(1);
  });
});

describe("syncProject — failure never escapes (item 9)", () => {
  it("returns a failing status instead of throwing when discovery breaks", async () => {
    const store = new FakeStore();
    const { adapter } = adapterWith({ listThrows: new Error("network down") });

    const result = await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    expect(result.status).toBe("failing");
    expect(result.error).toBe("network down");
    expect(store.syncStates.get("c1")!.lastError).toBe("network down");
  });

  it("marks expired when the token's expiry has passed, failing when it has not", async () => {
    const past = connection({ expiresAt: new Date(NOW.getTime() - DAY).toISOString() });
    const future = connection({ expiresAt: new Date(NOW.getTime() + DAY).toISOString() });
    const { adapter } = adapterWith({ listThrows: new AdapterAuthError(401, "rejected") });

    const a = await syncProject({ connection: past, adapter, store: new FakeStore(), quietAfterDays: 90, now: NOW });
    const b = await syncProject({ connection: future, adapter, store: new FakeStore(), quietAfterDays: 90, now: NOW });

    expect(a.status).toBe("expired");
    expect(b.status).toBe("failing");
  });

  it("keeps going when one resource fails, and still reports the others", async () => {
    const store = new FakeStore();
    const { adapter, collected } = adapterWith({
      repos: [
        { externalId: "1", name: "owner/ok" },
        { externalId: "2", name: "owner/bad" },
        { externalId: "3", name: "owner/alsook" },
      ],
      events: [event()],
      collectThrows: { "2": new Error("repo blew up") },
    });

    const result = await syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW });

    expect(collected).toEqual(["1", "2", "3"]);
    expect(result.detailed).toBe(2);
    expect(result.status).toBe("ok");
    expect(result.warnings).toEqual(["owner/bad: repo blew up"]);
  });

  it("survives the store failing to save bookkeeping", async () => {
    const store = new FakeStore();
    store.failOn = "saveSyncState";
    const { adapter } = adapterWith({ repos: [{ externalId: "1", name: "owner/repo" }] });

    await expect(
      syncProject({ connection: connection(), adapter, store, quietAfterDays: 90, now: NOW }),
    ).resolves.toMatchObject({ status: "ok" });
  });
});
