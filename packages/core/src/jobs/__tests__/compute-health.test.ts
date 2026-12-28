import { describe, expect, it } from "vitest";
import { computeHealth, decide } from "../compute-health.ts";
import { connection, event, FakeStore, resource } from "./fake-store.ts";
import type { DatabaseWarning, Project } from "../../types.ts";

const NOW = new Date("2026-12-22T12:00:00Z");

function project(over: Partial<Project> = {}): Project {
  return {
    id: "p1", name: "Koliseum", kind: "zenyra", clientName: null,
    health: "healthy", healthReason: null, pinned: false, ...over,
  };
}

const deployOk = event({
  source: "vercel", type: "deployment.ready", severity: "info",
  title: "web production deploy ready", externalId: "v1",
  occurredAt: "2026-12-22T11:00:00Z", payload: { project: "web" },
});

const deployFailed = event({
  source: "vercel", type: "deployment.error", severity: "critical",
  title: "web production deploy failed", externalId: "v2",
  occurredAt: "2026-12-22T11:30:00Z",
  payload: { project: "web", error: "BUILD_FAILED: exited with 1" },
});

const ciFailed = event({
  source: "github", type: "ci.result", severity: "critical",
  title: "owner/repo: CI failure", externalId: "g1",
  occurredAt: "2026-12-22T10:00:00Z", payload: { repo: "owner/repo", sha: "head1" },
});

const databaseWarning: DatabaseWarning = {
  resourceId: "r1", key: "k1", category: "security", severity: "critical",
  title: "RLS disabled in public", newAt: null, checkedAt: "2026-12-22T09:00:00Z",
};

describe("computeHealth — the rules in item 8", () => {
  it("is failing when the latest deploy failed", () => {
    const v = decide([resource()], [deployFailed], [connection({ status: "ok" })]);
    expect(v.health).toBe("failing");
    expect(v.reason).toContain("Latest deploy failed");
    expect(v.reason).toContain("BUILD_FAILED");
  });

  it("is failing when CI on the default branch failed", () => {
    const v = decide([resource()], [ciFailed], [connection({ status: "ok" })]);
    expect(v.health).toBe("failing");
    expect(v.reason).toContain("CI failed");
  });

  it("ignores a CI failure on an older commit once the latest commit is clean", () => {
    // A stale failure (old sha) must not outweigh the current commit, whose
    // only check passed — the case a deleted check context leaves behind.
    const staleFailure = event({
      source: "github", type: "ci.result", severity: "critical",
      title: "owner/repo: Vercel – old failure", externalId: "old",
      occurredAt: "2026-12-22T09:00:00Z", payload: { repo: "owner/repo", sha: "old" },
    });
    const currentHead = event({
      source: "github", type: "commit.head", severity: "info",
      title: "owner/repo: latest", externalId: "head",
      occurredAt: "2026-12-22T11:00:00Z", payload: { repo: "owner/repo", sha: "new" },
    });
    const currentPass = event({
      source: "github", type: "ci.result", severity: "info",
      title: "owner/repo: Vercel success", externalId: "pass",
      occurredAt: "2026-12-22T11:00:00Z", payload: { repo: "owner/repo", sha: "new" },
    });
    const v = decide([resource()], [staleFailure, currentHead, currentPass], [connection({ status: "ok" })]);
    expect(v.health).toBe("healthy");
  });

  it("is failing when a check on the latest commit failed", () => {
    const head = event({
      source: "github", type: "commit.head", severity: "info",
      title: "owner/repo: latest", externalId: "head",
      occurredAt: "2026-12-22T11:00:00Z", payload: { repo: "owner/repo", sha: "new" },
    });
    const failingNow = event({
      source: "github", type: "ci.result", severity: "critical",
      title: "owner/repo: CI failure", externalId: "fail",
      occurredAt: "2026-12-22T11:00:00Z", payload: { repo: "owner/repo", sha: "new" },
    });
    const v = decide([resource()], [head, failingNow], [connection({ status: "ok" })]);
    expect(v.health).toBe("failing");
  });

  it("is warning while a database warning is open", () => {
    const ok = [connection({ status: "ok" })];
    expect(decide([resource()], [], ok, [databaseWarning]))
      .toEqual({ health: "warning", reason: "Database warning: RLS disabled in public" });
    expect(decide([resource()], [], ok, [databaseWarning, { ...databaseWarning, key: "k2", title: "Other" }]).reason)
      .toBe("2 database warnings, including RLS disabled in public");
  });

  it("leaves out database warnings marked safe", () => {
    const ok = [connection({ status: "ok" })];
    const safe = { ...databaseWarning, safeAt: "2026-12-22T00:00:00Z" };
    expect(decide([resource()], [], ok, [safe])).toEqual({ health: "healthy", reason: null });
    expect(decide([resource()], [], ok, [safe, { ...databaseWarning, key: "k2", title: "Other" }]).reason)
      .toBe("Database warning: Other");
  });

  it("ignores advisor events, which are never taken back", () => {
    const old = event({ source: "supabase", type: "advisor.security", severity: "critical" });
    expect(decide([resource()], [old], [connection({ status: "ok" })]).health).toBe("healthy");
  });

  it("is warning when a connection is failing", () => {
    const v = decide([resource()], [deployOk], [connection({ status: "failing", label: "Golden Vercel" })]);
    expect(v.health).toBe("warning");
    expect(v.reason).toContain("Golden Vercel (failing)");
  });

  it("is warning when a connection is expired", () => {
    const v = decide([resource()], [], [connection({ status: "expired", label: "Golden GitHub" })]);
    expect(v.health).toBe("warning");
    expect(v.reason).toContain("expired");
  });

  it("is healthy otherwise", () => {
    const v = decide([resource()], [deployOk], [connection({ status: "ok" })]);
    expect(v.health).toBe("healthy");
    expect(v.reason).toBeNull();
  });

  it("is healthy for a project with nothing in it yet", () => {
    expect(decide([], [], [])).toEqual({ health: "healthy", reason: null });
  });

  it("prefers failing over warning when both apply", () => {
    const v = decide([resource()], [deployFailed], [connection({ status: "failing" })], [databaseWarning]);
    expect(v.health).toBe("failing");
  });

  it("uses the newest deploy, so an older failure does not outvote a later success", () => {
    const olderFailure = { ...deployFailed, occurredAt: "2026-12-22T08:00:00Z" };
    const newerSuccess = { ...deployOk, occurredAt: "2026-12-22T11:45:00Z" };
    const v = decide([resource()], [olderFailure, newerSuccess], [connection({ status: "ok" })]);
    expect(v.health).toBe("healthy");
  });

  it("ignores a failed preview deploy", () => {
    const failedPreview = { ...deployFailed, payload: { ...deployFailed.payload, target: "preview" } };
    const v = decide([resource()], [deployOk, failedPreview], [connection({ status: "ok" })]);
    expect(v.health).toBe("healthy");
  });

  it("does not let a good preview hide a failed production deploy", () => {
    const failed = { ...deployFailed, payload: { ...deployFailed.payload, target: "production" } };
    const goodPreview = {
      ...deployOk, occurredAt: "2026-12-22T11:45:00Z", payload: { project: "web", target: "preview" },
    };
    const v = decide([resource()], [failed, goodPreview], [connection({ status: "ok" })]);
    expect(v.health).toBe("failing");
  });
});

describe("computeHealth — writing to the project", () => {
  it("writes health and reason when they change", async () => {
    const store = new FakeStore();
    const p = project();
    store.projects.push(p);

    const result = await computeHealth({
      project: p, resources: [resource()], events: [deployFailed],
      connections: [connection({ status: "ok" })], store, now: NOW,
    });

    expect(result.changed).toBe(true);
    expect(result.health).toBe("failing");
    expect(store.healthWrites).toHaveLength(1);
    expect(store.healthWrites[0]).toMatchObject({ projectId: "p1", health: "failing" });
  });

  it("writes nothing when the verdict is unchanged", async () => {
    const store = new FakeStore();
    const p = project({ health: "healthy", healthReason: null });
    store.projects.push(p);

    const result = await computeHealth({
      project: p, resources: [resource()], events: [deployOk],
      connections: [connection({ status: "ok" })], store, now: NOW,
    });

    expect(result.changed).toBe(false);
    expect(store.healthWrites).toHaveLength(0);
  });
});
