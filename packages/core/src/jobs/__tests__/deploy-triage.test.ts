import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordNotifier } from "../../adapters/impl/discord.ts";
import type { Project, TriggerEvent } from "../../types.ts";
import { keyLines, redact } from "../automations/deploy-triage.ts";
import { runAutomations, runRequested } from "../automations/run-automations.ts";
import { automationRun, connection, event, FakeStore } from "./fake-store.ts";

const NOW = new Date("2026-12-23T06:00:00.000Z");
const LOG = [
  "Cloning repository", "npm warn deprecated thing: failed to matter", "Compiled with 0 errors",
  "\u001b[31mFailed to compile.\u001b[0m\n", "./app/page.tsx:5:3", "Type error: Property 'x' does not exist.",
  "Error: Command \"npm run build\" exited with 1",
];
const failure = (over: Partial<TriggerEvent> = {}): TriggerEvent => ({
  ...event({
    source: "vercel", type: "deployment.error", externalId: "vercel:deployment:dpl_1:error", url: "https://shop.vercel.app",
    occurredAt: "2026-12-23T05:58:00.000Z", payload: { project: "shop-web", target: "preview", error: "BUILD_FAILED: exited with 1" },
  }),
  projectId: "p1", ...over,
});

function setup({ kind = "zenyra" as Project["kind"], log = LOG as string[] | null, details = true, bot = true } = {}) {
  const store = new FakeStore();
  store.connections = [connection({ provider: "vercel", secretName: "VC" })];
  store.projects = [{ id: "p1", name: "Shop", kind, clientName: null, health: "failing", healthReason: null, pinned: false }];
  store.triggerEvents = [failure()];
  store.automations = [{
    id: "a1", name: "Failed-deploy triage", trigger: { kind: "event", type: "deployment.error", filters: {} }, action: "deploy.triage",
    gate: "none", notify: "both", enabled: true, enabledAt: "2026-12-20T00:00:00Z", probationUntil: "2026-12-21T00:00:00Z",
  }];
  const calls: string[] = [];
  const posts: { url: string; auth: string | null; body: any }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://discord")) {
      posts.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
      return Response.json({ id: "m1" });
    }
    calls.push(`${init.method} ${new URL(url).pathname}`);
    if (url.includes("/events")) {
      return log ? Response.json(log.map((text) => ({ type: "stdout", text })).reverse()) : new Response("", { status: 500 });
    }
    return details
      ? Response.json({ errorCode: "BUILD_FAILED", errorMessage: "exited with 1", inspectorUrl: "https://vercel.com/i", meta: { githubCommitRef: "feat/x", githubCommitMessage: "Add x\n\nmore" } })
      : new Response("", { status: 404 });
  });
  const input = {
    store, now: NOW, secret: () => "token",
    notifier: new DiscordNotifier({
      webhookUrl: async (channel) => `https://discord.example/${channel}`,
      bot: async () => (bot ? { token: "b", channelId: "42" } : null),
    }),
  };
  return { store, calls, posts, input, run: () => runAutomations(input) };
}
afterEach(() => vi.unstubAllGlobals());

describe("failed-deploy triage", () => {
  it("files one task and posts the cause as the bot, with a Start fix button", async () => {
    const { store, calls, posts, run } = setup();
    await run();
    await run();
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]).toMatchObject({ status: "succeeded", projectId: "p1", summary: "Shop preview: BUILD_FAILED: exited with 1" });
    expect(store.tasks).toHaveLength(1);
    expect(store.tasks[0]).toMatchObject({ sourceKey: "vercel:vercel:deployment:dpl_1:error", projectId: "p1", title: "Fix the failed preview deploy of Shop" });
    expect(store.tasks[0]!.spec).toContain("Branch: feat/x\nCommit: Add x\nFrom the build log:\nFailed to compile.");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: "https://discord.com/api/v10/channels/42/messages", auth: "Bot b" });
    expect(posts[0]!.body.content).toContain("**Deploy failed: Shop (preview)**\nCause: BUILD_FAILED: exited with 1");
    expect(posts[0]!.body.components[0].components).toEqual([{ type: 2, style: 1, label: "Start fix", custom_id: "fix:task_1" }]);
    expect(calls).toEqual(["GET /v13/deployments/dpl_1", "GET /v3/deployments/dpl_1/events"]);
  });

  it("never reads or posts a client's build log or commit", async () => {
    const { store, calls, posts, run } = setup({ kind: "client" });
    await run();
    expect(calls).toEqual(["GET /v13/deployments/dpl_1"]);
    expect(posts[0]!.body.content).not.toMatch(/Failed to compile|Add x|log/);
    expect(store.tasks[0]!.spec).toContain("Cause: BUILD_FAILED");
  });

  it("still reports what it knows when Vercel cannot be read", async () => {
    for (const over of [{ log: null }, { details: false }]) {
      const { store, posts, run } = setup(over);
      await run();
      expect(store.runs[0]!.status).toBe("succeeded");
      expect(posts[0]!.body.content).toContain("The build log could not be read.");
    }
  });

  it("leaves room in Discord's limit for the approval question", async () => {
    const { posts, run } = setup({ log: Array.from({ length: 20 }, (_, i) => `Error ${i}: ${"word ".repeat(100)}`) });
    await run();
    expect(posts[0]!.body.content.length).toBeLessThan(1700);
    expect(posts[0]!.body.content).toMatch(/```\nhttps:\/\/vercel\.com\/i$/);
  });

  it("says when a later deploy to the same place worked", async () => {
    const { store, posts, run } = setup();
    const ready = (target: string, occurredAt: string) =>
      failure({ type: "deployment.ready", occurredAt, payload: { project: "shop-web", target } });
    store.triggerEvents.push(ready("production", "2026-12-23T05:59:00Z"), ready("preview", "2026-12-23T05:57:00Z"));
    await run();
    expect(posts[0]!.body.content).not.toContain("has worked since");
    store.triggerEvents.push(ready("preview", "2026-12-23T05:59:00Z"));
    store.runs = [];
    await run();
    expect(posts[1]!.body.content).toContain("A later preview deploy has worked since.");
    expect(store.tasks).toHaveLength(1);
  });

  it("looks at the newest failure on Run now, or says there is none", async () => {
    const { store, posts, input } = setup();
    store.triggerEvents.unshift(failure({ externalId: "vercel:deployment:dpl_0:error", occurredAt: "2026-12-14T00:00:00Z" }));
    store.runs = [automationRun({ id: "r1" }), automationRun({ id: "r2" })];
    await runRequested(input, "r1");
    expect(store.tasks[0]!.sourceKey).toContain("dpl_1");
    store.triggerEvents = [];
    await runRequested(input, "r2");
    expect(posts[1]).toMatchObject({ url: "https://discord.example/logs?wait=true", auth: null });
    expect(posts[1]!.body).not.toHaveProperty("components");
    expect(store.runs[1]).toMatchObject({ status: "succeeded", summary: "No failed deploys in the last 30 days" });
  });

  it("fails visibly when the bot is not set up", async () => {
    const { store, run } = setup({ bot: false });
    await run();
    expect(store.runs[0]).toMatchObject({ status: "failed" });
    expect(store.runs[0]!.summary).toContain("Discord post failed: the bot is not set up");
  });
});

describe("build log lines", () => {
  it("starts at the first real problem and skips warnings", () => {
    expect(keyLines(LOG)).toEqual([
      "Failed to compile.", "./app/page.tsx:5:3", "Type error: Property 'x' does not exist.", "Error: Command \"npm run build\" exited with 1",
    ]);
    expect(keyLines(["All good", "Done"])).toEqual([]);
  });

  it("hides anything that looks like a credential, and nothing else", () => {
    const fake = "a1".repeat(20);
    for (const text of [`API_KEY=${fake}`, `"password": "hunter22"`, `postgres://me:hunter22@db/x`, `Authorization: Bearer ${fake}`, `saw ${fake}`, `eyJhbGciOiJIUzI1NiJ9.abc.def`]) {
      expect(redact(text)).toContain("[hidden]");
      expect(redact(text)).not.toMatch(/hunter22|a1a1a1|eyJ/);
    }
    for (const text of ["Type error: Property 'token' does not exist.", "Module not found: Can't resolve './components/very-long-name-of-a-component-file'", "./app/page.tsx:5:3"]) {
      expect(redact(text)).toBe(text);
    }
  });
});
