import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubAdapter } from "../../adapters/impl/github.ts";
import { signatureMatches } from "../../adapters/impl/signature.ts";
import { VercelAdapter } from "../../adapters/impl/vercel.ts";
import { decide } from "../compute-health.ts";
import { receiveWebhook } from "../receive-webhook.ts";
import { connection, FakeStore, resource } from "./fake-store.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const SHA = "abc1234def";
const REPO = { id: 1, default_branch: "main" };
const repo = resource({ projectId: "p1" });
const site = resource({
  id: "res_2", connectionId: "c2", provider: "vercel", externalId: "prj_1", name: "web", projectId: "p1",
});

function setup() {
  const store = new FakeStore();
  store.connections = [connection(), connection({ id: "c2", provider: "vercel" })];
  store.resources = [{ ...repo }, { ...site }];
  store.projects = [{
    id: "p1", name: "P", kind: "zenyra", clientName: null,
    health: "healthy", healthReason: null, pinned: false,
  }];
  const github = (kind: string, delivery: object) =>
    receiveWebhook({ provider: "github", kind, delivery: { repository: REPO, ...delivery }, store, now: NOW });
  return { store, github };
}

const push = (branch: string) => ({
  ref: `refs/heads/${branch}`, deleted: false,
  head_commit: { id: SHA, message: "Fix it\n\nbody", url: "https://x/c", timestamp: "2026-12-22T11:00:00+08:00" },
});
const run = (over: object = {}) => ({
  workflow_run: {
    id: 99, run_attempt: 1, name: "CI", head_sha: SHA, status: "completed", conclusion: "failure",
    html_url: "https://x/r", updated_at: "2026-12-22T03:40:00Z",
    head_branch: "main", head_repository: { id: 1 }, ...over,
  },
});
const pull = (over: object = {}) => ({
  pull_request: {
    number: 7, title: "T", state: "open", draft: false, merged_at: null,
    html_url: "https://x/7", updated_at: "2026-12-22T03:00:00Z", ...over,
  },
});
const status = (over: object = {}) => ({
  id: 5, sha: SHA, context: "Vercel", state: "success", target_url: null,
  updated_at: "2026-12-22T03:41:00Z", branches: [{ name: "main" }], ...over,
});

describe("receiveWebhook — GitHub", () => {
  it("stores nothing new when the sync polls the same happenings afterwards", async () => {
    const { store, github } = setup();
    for (const [kind, body] of [
      ["push", push("main")], ["pull_request", pull()], ["workflow_run", run()], ["status", status()],
    ] as const) {
      expect((await github(kind, body)).outcome).toBe("stored");
    }

    const answers: [string, unknown][] = [
      ["/pulls?", [pull().pull_request]],
      ["/commits/HEAD", { sha: SHA, html_url: "u", commit: { message: "Fix it", author: { date: "2026-12-22T03:00:00Z" } } }],
      ["/actions/runs", { workflow_runs: [run().workflow_run] }],
      ["/status", { state: "success", statuses: [status()] }],
    ];
    const adapter = new GitHubAdapter({
      token: "t",
      fetch: async (url) => new Response(JSON.stringify(answers.find(([part]) => String(url).includes(part))?.[1])),
    });
    const polled = await adapter.collectEvents(repo);
    expect(polled).toHaveLength(4);
    expect(await store.insertEvents(polled)).toBe(0);
  });

  it("keeps branch work away from project health", async () => {
    const { store, github } = setup();
    await github("push", push("feature"));
    await github("workflow_run", run({ head_branch: "feature" }));
    await github("workflow_run", run({ id: 100, head_repository: { id: 2 } })); // a fork's "main"
    await github("status", status({ state: "failure", branches: [{ name: "feature" }] }));
    expect(store.offered.map((e) => e.type)).toEqual(["commit.branch", "ci.branch", "ci.branch", "ci.branch"]);
    expect(decide([repo], store.offered, []).health).toBe("healthy");
  });

  it("goes red on a failure and green again when the re-run passes", async () => {
    const { store, github } = setup();
    await github("push", push("main"));
    await github("workflow_run", run());
    expect(decide([repo], store.offered, []).health).toBe("failing");
    await github("workflow_run", run({ run_attempt: 2, conclusion: "success", updated_at: "2026-12-22T03:50:00Z" }));
    expect(decide([repo], store.offered, []).health).toBe("healthy");
  });

  it("records a merge as its own event, and skips what carries no news", async () => {
    const { store, github } = setup();
    await github("pull_request", pull());
    await github("pull_request", pull({ state: "closed", merged_at: "2026-12-22T03:00:00Z" }));
    expect(store.offered.map((e) => e.type)).toEqual(["pull_request.open", "pull_request.merged"]);

    for (const [kind, body] of [
      ["ping", {}], ["push", { ...push("main"), deleted: true }], ["push", { ...push("main"), ref: "refs/tags/v1" }],
      ["workflow_run", run({ status: "in_progress", conclusion: null })], ["status", status({ state: "pending" })],
      ["push", { ...push("main"), repository: { ...REPO, id: 404 } }],
    ] as const) {
      expect((await github(kind, body)).outcome).toBe("ignored");
    }
    expect(store.offered).toHaveLength(2);
  });

  it("ignores hidden repos and reports a repeated delivery as a duplicate", async () => {
    const { store, github } = setup();
    await github("push", push("main"));
    expect((await github("push", push("main"))).outcome).toBe("duplicate");
    store.resources[0]!.hidden = true;
    expect((await github("pull_request", pull())).outcome).toBe("ignored");
  });
});

describe("receiveWebhook — Vercel", () => {
  const delivery = (type: string) => ({
    type, createdAt: 1797940000000,
    payload: { project: { id: "prj_1" }, target: "production", deployment: { id: "dpl_1", url: "web-1.vercel.app" } },
  });
  const adapter = new VercelAdapter({
    token: "t",
    fetch: async () => new Response(JSON.stringify({ deployments: [{
      uid: "dpl_1", name: "web", url: "web-1.vercel.app", state: "ERROR", target: "production",
      created: 1797940000000, errorCode: "BUILD_FAILED", errorMessage: "exited with 1",
    }] })),
  });

  it("stores each state once, matching the sync, and looks up why a deploy failed", async () => {
    const { store } = setup();
    const send = (type: string) => receiveWebhook({
      provider: "vercel", kind: "", delivery: delivery(type), store, now: NOW,
      collect: (r) => adapter.collectEvents(r),
    });
    await send("deployment.created");
    await send("deployment.error");
    expect(store.offered.map((e) => e.type)).toEqual(["deployment.building", "deployment.error"]);
    expect(store.offered[1]!.payload["error"]).toBe("BUILD_FAILED: exited with 1");
    expect(await store.insertEvents(await adapter.collectEvents(site))).toBe(0);
    expect((await send("deployment.promoted")).outcome).toBe("ignored");
  });

  it("still records the failure when the reason can't be read", async () => {
    const { store } = setup();
    const result = await receiveWebhook({
      provider: "vercel", kind: "", delivery: delivery("deployment.error"), store, now: NOW,
      collect: async () => { throw new Error("down"); },
    });
    expect(result.outcome).toBe("stored");
    expect(store.offered[0]!.severity).toBe("critical");
  });

  it("does not let a new build hide the last failure", () => {
    const base = { source: "vercel" as const, url: null, payload: { project: "web" }, title: "t" };
    const failed = { ...base, type: "deployment.error", severity: "critical" as const, externalId: "a", occurredAt: "2026-12-22T10:00:00Z" };
    const building = { ...base, type: "deployment.building", severity: "info" as const, externalId: "b", occurredAt: "2026-12-22T11:00:00Z" };
    expect(decide([site], [failed, building], []).health).toBe("failing");
  });
});

describe("signatureMatches", () => {
  const body = new TextEncoder().encode('{"a":1}');
  const sign = (hash: string, secret = "s3") => createHmac(hash, secret).update(body).digest("hex");

  it("accepts only the right secret, body and algorithm", async () => {
    expect(await signatureMatches("SHA-256", "s3", body, sign("sha256"))).toBe(true);
    expect(await signatureMatches("SHA-1", "s3", body, sign("sha1"))).toBe(true);
    expect(await signatureMatches("SHA-256", "s3", body, sign("sha256", "other"))).toBe(false);
    expect(await signatureMatches("SHA-256", "s3", new TextEncoder().encode('{"a":2}'), sign("sha256"))).toBe(false);
    for (const bad of ["", "zz", sign("sha1"), "z".repeat(64)]) {
      expect(await signatureMatches("SHA-256", "s3", body, bad)).toBe(false);
    }
    expect(await signatureMatches("SHA-256", "", body, sign("sha256"))).toBe(false);
  });
});
