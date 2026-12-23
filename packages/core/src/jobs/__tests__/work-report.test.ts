import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { Notification } from "../../adapters/notifications.ts";
import type { Automation, Project, Run } from "../../types.ts";
import { reportPdf } from "../automations/report-pdf.ts";
import { runAutomations, runRequested } from "../automations/run-automations.ts";
import { automationRun, connection, FakeStore } from "./fake-store.ts";

const NOW = new Date("2026-12-23T04:00:00.000Z");
const project = (id: string, name: string, kind: Project["kind"]): Project =>
  ({ id, name, kind, clientName: null, health: "healthy", healthReason: null, pinned: false });

const run = (over: Partial<Run> = {}): Run => ({
  ...automationRun(), kind: "agent_session", automationId: null, claudeSessionId: "s1",
  status: "succeeded", repo: "me/tool", projectId: "own1", commits: 2,
  pullRequests: [{ number: 7, url: "https://github.com/me/tool/pull/7" }],
  summary: "Built the tool.\nAlso fixed Acme.", agentSeconds: 3900, handsOnSeconds: 600,
  startedAt: "2026-12-23T01:00:00.000Z", finishedAt: "2026-12-23T03:00:00.000Z", ...over,
});
const client = (over: Partial<Run> = {}) => run({
  repo: "acme/site", projectId: "c1", commits: 1,
  pullRequests: [{ number: 3, url: "https://github.com/acme/site/pull/3" }], ...over,
});

function setup(...runs: Run[]) {
  const store = new FakeStore();
  store.projects = [project("own1", "Tool", "zenyra"), project("c1", "Acme", "client")];
  store.connections = [connection()];
  store.sessionRuns = runs;
  store.automations = [{
    id: "a1", name: "Session work report", trigger: { kind: "event", type: "run.finished", filters: {} },
    action: "work.report", gate: "none", notify: "both", enabled: true,
    enabledAt: "2026-12-23T00:00:00.000Z", probationUntil: "2026-12-01T00:00:00.000Z",
  } satisfies Automation];
  const sent: Notification[] = [];
  const notifier = { send: async (n: Notification) => { sent.push(n); return { delivered: true, externalId: "1", error: null }; } };
  vi.stubGlobal("fetch", async (url: string) => Response.json({
    number: 1, title: url.includes("acme") ? "Acme header" : "Add the tool", state: "closed",
    merged_at: "2026-12-23T02:00:00Z", draft: false, html_url: "", updated_at: "",
  }));
  return { store, sent, input: { store, notifier, now: NOW, secret: () => "token" } };
}
afterEach(() => vi.unstubAllGlobals());

describe("session work report", () => {
  it("posts what was done, the PRs as GitHub has them, and both times, once", async () => {
    const { store, sent, input } = setup(run());
    await runAutomations(input);
    store.sessionRuns[0]!.finishedAt = "2026-12-23T03:40:00.000Z"; // reopened, then closed again
    await runAutomations(input);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "Work Report: Tool", target: { channel: "reports" } });
    expect(sent[0]!.body).toBe([
      "Wed, Dec 23, 9:00 AM to Wed, Dec 23, 11:00 AM (Manila time)",
      "\n**What was done**\n• Built the tool.\n• Also fixed Acme.",
      "\n**Pull requests**\n• #7 Add the tool (merged): https://github.com/me/tool/pull/7",
      "\n**Commits**\n• 2",
      "\n**Time**\n• Hands-on (Golden): 0h 10m\n• Agent run time: 1h 05m",
    ].join("\n"));
    expect(sent[0]!.file!.name).toBe("work-report-tool-2026-12-23.pdf");
    expect(store.runs[0]).toMatchObject({ projectId: "own1", summary: "Tool: 1 PR, 2 commits" });
  });

  it("gives a client only its own repo, never the shared summary or time", async () => {
    const { sent, input } = setup(run(), client());
    await runAutomations(input);
    expect(sent.map((s) => s.title).sort()).toEqual(["Work Report: Acme", "Work Report: Tool"]);
    const acme = sent.find((s) => s.title.endsWith("Acme"))!.body;
    expect(acme).toContain("#3 Acme header (merged)");
    expect(acme).toContain("Not measured separately");
    expect(acme).not.toMatch(/tool|0h 10m/i);
  });

  it("gives a client the full summary and time when the session was only theirs", async () => {
    const { sent, input } = setup(client({ summary: "Rebuilt the header." }));
    await runAutomations(input);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain("Rebuilt the header.");
    expect(sent[0]!.body).toContain("Agent run time: 1h 05m");
  });

  it("waits for a session that is open or only just closed, and skips an empty one", async () => {
    for (const runs of [
      [run(), run({ repo: "me/other", status: "running", finishedAt: null })],
      [run({ finishedAt: "2026-12-23T03:55:00.000Z" })],
      [run({ commits: 0, pullRequests: [], summary: "Ended without a written summary.\nNo commits or PRs were made in this repo." })],
    ]) {
      const { store, input } = setup(...runs);
      await runAutomations(input);
      expect(store.runs).toHaveLength(0);
    }
  });

  it("says so when time was not measured or GitHub cannot be read", async () => {
    const { sent, input } = setup(run({ agentSeconds: null, handsOnSeconds: null }));
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    await runAutomations(input);
    expect(sent[0]!.body).toContain("Agent run time: not measured");
    expect(sent[0]!.body).toContain("#7 (could not be read from GitHub)");
  });

  it("sends the latest session again on Run now, and fails plainly with none", async () => {
    const { store, sent, input } = setup(run({ claudeSessionId: "s0", finishedAt: "2026-12-20T03:00:00.000Z", commits: 9 }), run());
    store.runs.push(automationRun());
    await runRequested(input, "run_1");
    expect(sent[0]!.body).toContain("**Commits**\n• 2");

    const none = setup();
    none.store.runs.push(automationRun());
    expect(await runRequested(none.input, "run_1")).toContain("no finished session to report");
  });
});

describe("reportPdf", () => {
  it("survives emoji, endless words and more than a page", async () => {
    const items = Array.from({ length: 80 }, (_, i) => `✅ Item ${i} → “señor” ${"x".repeat(200)}`);
    const pdf = await PDFDocument.load(await reportPdf("T", "S", [{ heading: "H", items }]));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(pdf.getTitle()).toBe("T");
  });
});
