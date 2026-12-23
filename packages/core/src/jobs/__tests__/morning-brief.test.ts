import { afterEach, describe, expect, it, vi } from "vitest";
import type { Notification } from "../../adapters/notifications.ts";
import type { Approval, Automation, Project, Run, TriggerEvent } from "../../types.ts";
import { briefSections } from "../../view/brief.ts";
import { runAutomations } from "../automations/run-automations.ts";
import { automationRun, connection, event, FakeStore, resource } from "./fake-store.ts";

// 8:03 AM in Manila.
const NOW = new Date("2026-12-24T00:03:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const project = (id: string, name: string, over: Partial<Project> = {}): Project =>
  ({ id, name, kind: "zenyra", clientName: null, health: "healthy", healthReason: null, pinned: false, ...over });
const deploy = (state: "ready" | "error", target: string, h: number, over: Partial<TriggerEvent> = {}): TriggerEvent => ({
  ...event({ source: "vercel", type: `deployment.${state}`, occurredAt: hoursAgo(h) }), projectId: "p1",
  payload: { project: "board-web", target, ...(state === "error" ? { error: "Build failed" } : {}) }, ...over,
});
const session = (over: Partial<Run>): Run => ({
  ...automationRun(), kind: "agent_session", claudeSessionId: "s1", status: "running",
  repo: "me/tool", startedAt: hoursAgo(2), ...over,
});
const pull = (number: number, over = {}) => ({
  number, title: `Change ${number}`, state: "open", merged_at: null, draft: false,
  html_url: `https://github.com/me/tool/pull/${number}`, updated_at: hoursAgo(number), ...over,
});

function setup(pulls: Record<string, unknown[] | null> = {}) {
  const store = new FakeStore();
  store.projects = [project("p1", "Board")];
  store.connections = [connection({ status: "ok" })];
  store.resources = Object.keys(pulls).map((name, i) => resource({ id: `r${i}`, externalId: `${i}`, name }));
  store.automations = [{
    id: "a1", name: "Morning brief", trigger: { kind: "schedule", cron: "0 8 * * *" }, action: "morning.brief",
    gate: "none", notify: "both", enabled: true, enabledAt: hoursAgo(48), probationUntil: hoursAgo(1),
  } satisfies Automation];
  const sent: Notification[] = [];
  const notifier = { send: async (n: Notification) => { sent.push(n); return { delivered: true, externalId: "1", error: null }; } };
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    const list = pulls[/repos\/([^/]+\/[^/]+)\/pulls/.exec(url)![1]!];
    return list ? Response.json(list) : new Response("", { status: 404 });
  });
  return { store, sent, calls, input: { store, notifier, now: NOW, secret: () => "token" } };
}
afterEach(() => vi.unstubAllGlobals());

describe("morning brief", () => {
  it("says so when nothing is going on, once a day", async () => {
    const { store, sent, input } = setup();
    await runAutomations(input);
    await runAutomations(input);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "Morning brief: Thu, Dec 24", target: { channel: "logs" } });
    expect(sent[0]!.body).toBe([
      "**Needs you**\n• Nothing", "**Deploys, last 24 hours**\n• None",
      "**Agent sessions in progress**\n• None", "**Open PRs (0)**\n• None",
    ].join("\n\n"));
    expect(store.runs[0]!.summary).toBe("Nothing needs you · 0 deploys, 0 failed · 0 open PRs · 0 sessions in progress");
  });

  it("lists what needs the owner first", async () => {
    const { store, sent, input } = setup();
    store.approvals = [{ id: "g", gateType: "prod_sql", title: "Add a column" } as Approval];
    store.projects.push(project("p2", "Shop", { health: "failing", healthReason: "Latest deploy failed" }));
    store.connections.push(
      connection({ id: "c2", label: "Vercel", provider: "vercel", status: "ok", expiresAt: hoursAgo(-24 * 14) }),
      connection({ id: "c3", label: "Later", provider: "vercel", status: "ok", expiresAt: hoursAgo(-24 * 16) }),
      connection({ id: "c4", label: "Old", provider: "vercel", status: "expired", expiresAt: hoursAgo(30) }),
      connection({ id: "c5", label: "Supabase", provider: "supabase", status: "failing" }),
    );
    await runAutomations(input);
    expect(sent[0]!.body.split("\n\n")[0]).toBe([
      "**Needs you**", "• Approve or reject: Add a column (Prod SQL)", "• Shop is failing: Latest deploy failed",
      "• Old token has expired", "• Supabase is not syncing (failing)", "• Vercel token expires in 14 days",
    ].join("\n"));
  });

  it("counts the last day's deploys and says when a failure was followed by a good one", async () => {
    const { store, sent, input } = setup();
    store.triggerEvents = [
      deploy("ready", "production", 1), deploy("ready", "production", 30), deploy("ready", "preview", 2),
      deploy("error", "production", 3), deploy("error", "preview", 1),
      deploy("ready", "production", 5, { projectId: null, payload: { project: "loose", target: "production" } }),
    ];
    await runAutomations(input);
    expect(sent[0]!.body.split("\n\n")[1]).toBe([
      "**Deploys, last 24 hours**", "• Failed: Board production: Build failed (a later one worked)",
      "• Failed: Board preview: Build failed", "• Production: Board 1, loose 1", "• Previews: 1",
    ].join("\n"));
  });

  it("reads open pull requests live, and names a repo it could not read", async () => {
    const many = Array.from({ length: 9 }, (_, i) => pull(i + 1));
    const { store, sent, calls, input } = setup({ "me/tool": many, "me/gone": null, "me/hidden": [pull(99)] });
    store.resources[2]!.hidden = true;
    await runAutomations(input);
    const { body } = sent[0]!;
    expect(body).toContain("**Open PRs (9)**\n• tool [#1](https://github.com/me/tool/pull/1) Change 1\n");
    expect(body).toContain("• and 1 more\n\n**Could not be read from GitHub**\n• gone");
    expect(body).not.toContain("#99");
    expect(calls.every((c) => c.startsWith("GET https://api.github.com/"))).toBe(true);
  });

  it("shows a session once, with every repo it is in, and leaves out finished ones", async () => {
    const { store, sent, input } = setup();
    store.sessionRuns = [
      session({ id: "1", startedAt: hoursAgo(1) }), session({ id: "2", repo: "me/app" }),
      session({ id: "3", claudeSessionId: "s2", status: "succeeded" }),
    ];
    await runAutomations(input);
    expect(sent[0]!.body).toContain("in progress**\n• app, tool: started Thu, Dec 24, 6:03 AM\n\n");
  });

  it("still fits one Discord message at its fullest", async () => {
    const long = "A very long title that goes on and on ".repeat(5);
    const { store, sent, input } = setup({
      "me/a-long-repository-name": Array.from({ length: 30 }, (_, i) => pull(i + 100, { title: long })),
    });
    store.triggerEvents = [deploy("error", "production", 3, { payload: { project: "b", target: "production", error: long } })];
    store.sessionRuns = [session({})];
    await runAutomations(input);
    expect(sent[0]!.body.length).toBeLessThan(1900);
  });
});

describe("briefSections", () => {
  it("reads the stored text back, linking only https pull request links", () => {
    expect(briefSections("**Open PRs (2)**\n• tool [#1](https://github.com/me/tool/pull/1) Add x\n• a [#2](javascript:alert) y")).toEqual([{
      heading: "Open PRs (2)",
      items: [
        [{ text: "tool ", url: null }, { text: "#1", url: "https://github.com/me/tool/pull/1" }, { text: " Add x", url: null }],
        [{ text: "a [#2](javascript:alert) y", url: null }],
      ],
    }]);
  });
});
