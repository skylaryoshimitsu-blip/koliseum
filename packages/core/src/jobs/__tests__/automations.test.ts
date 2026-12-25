import { describe, expect, it } from "vitest";
import type { DeliveryResult, Notification } from "../../adapters/notifications.ts";
import { DiscordNotifier } from "../../adapters/impl/discord.ts";
import type { Automation, TriggerEvent } from "../../types.ts";
import { describeTrigger } from "../../view/automations.ts";
import { AUTOMATION_ACTIONS, type AutomationAction } from "../automations/actions.ts";
import { lastOccurrence } from "../automations/cron.ts";
import { runAutomations, runRequested } from "../automations/run-automations.ts";
import { automationRun, connection, event, FakeStore } from "./fake-store.ts";

/** 8:02 in the morning in Manila. */
const NOW = new Date("2026-12-23T00:02:00.000Z");

const automation = (over: Partial<Automation> = {}): Automation => ({
  id: "a1", name: "Brief", trigger: { kind: "schedule", cron: "0 8 * * *" }, action: "say",
  gate: "none", notify: "home", enabled: true, enabledAt: "2026-12-22T12:00:00.000Z",
  probationUntil: "2026-12-01T00:00:00.000Z", ...over,
});

const failedDeploy = (over: Partial<TriggerEvent> = {}): TriggerEvent => ({
  ...event({ source: "vercel", type: "deployment.error", externalId: "d1", payload: { target: "production" } }),
  projectId: "p1", ...over,
});

function setup(over: Partial<Automation> = {}, run?: AutomationAction["run"]) {
  const store = new FakeStore();
  store.automations = [automation(over)];
  const sent: Notification[] = [];
  let reply: DeliveryResult = { delivered: true, externalId: "1", error: null };
  const input = {
    store, now: NOW,
    notifier: { send: async (n: Notification) => { sent.push(n); return reply; } },
    actions: {
      say: { description: "", channel: "reports" as const, kind: "reports" as const, run: run ?? (async () => ({ summary: "hi" })) },
    },
  };
  return { store, sent, input, discordDown: () => { reply = { delivered: false, externalId: null, error: "Discord answered 500" }; } };
}

describe("lastOccurrence", () => {
  const at = (cron: string, now: string) => lastOccurrence(cron, new Date(now))?.toISOString();

  it("reads the schedule in Manila time", () => {
    expect(at("0 8 * * *", "2026-12-23T00:00:00Z")).toBe("2026-12-23T00:00:00.000Z");
    expect(at("0 8 * * *", "2026-12-22T23:59:59Z")).toBe("2026-12-22T00:00:00.000Z");
    expect(at("0 2 * * *", "2026-12-23T01:00:00Z")).toBe("2026-12-22T18:00:00.000Z");
  });

  it("handles steps, lists, ranges, weekdays and month days", () => {
    expect(at("0 */6 * * *", "2026-12-23T05:00:00Z")).toBe("2026-12-23T04:00:00.000Z");
    expect(at("15,45 9-10 * * *", "2026-12-23T03:00:00Z")).toBe("2026-12-23T02:45:00.000Z");
    // Monday in Manila, still Sunday in UTC.
    expect(at("0 7 * * 1", "2026-12-23T00:00:00Z")).toBe("2026-12-20T23:00:00.000Z");
    expect(at("0 0 1 * *", "2026-12-23T00:00:00Z")).toBe("2026-11-30T16:00:00.000Z");
  });

  it("refuses a schedule it cannot read", () => {
    for (const bad of ["", "0 8 * *", "60 8 * * *", "0 8 * * mon", "*/0 * * * *", "5-1 * * * *"]) {
      expect(() => lastOccurrence(bad, NOW)).toThrow();
    }
  });
});

describe("runAutomations", () => {
  it("runs a schedule once per time, and not for a time before it was switched on", async () => {
    const { store, input } = setup();
    await runAutomations(input);
    await runAutomations(input);
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]).toMatchObject({ key: "schedule:2026-12-23T00:00:00.000Z", status: "succeeded", summary: "hi" });

    const late = setup({ enabledAt: "2026-12-23T00:01:00.000Z" });
    await runAutomations(late.input);
    expect(late.store.runs).toHaveLength(0);
  });

  it("runs once per matching event, filed under the event's project", async () => {
    const seen: string[] = [];
    const { store, input } = setup(
      { trigger: { kind: "event", type: "deployment.error", filters: { target: "production" } } },
      async ({ event: e }) => { seen.push(e!.externalId); return { summary: "x" }; },
    );
    store.triggerEvents = [
      failedDeploy({ externalId: "d2" }), failedDeploy(),
      failedDeploy({ externalId: "d3", payload: { target: "preview" } }),
    ];
    await runAutomations(input);
    await runAutomations(input);
    expect(seen).toEqual(["d1", "d2"]);
    expect(store.runs[0]).toMatchObject({ projectId: "p1", key: "event:vercel:d1" });
    expect(store.eventsSince[0]).toBe("2026-12-22T12:00:00.000Z");
  });

  it("leaves alone what is switched off or manual", async () => {
    for (const over of [{ enabled: false }, { trigger: { kind: "manual" as const } }]) {
      const { store, input } = setup(over);
      await runAutomations(input);
      expect(store.runs).toHaveLength(0);
    }
  });

  it("posts on probation, then goes quiet unless Discord was asked for", async () => {
    const probation = setup({ probationUntil: "2027-01-01T00:00:00.000Z" });
    await runAutomations(probation.input);
    expect(probation.sent[0]).toMatchObject({ title: "PROBATION · Brief", body: "hi", target: { channel: "reports" } });

    const quiet = setup();
    await runAutomations(quiet.input);
    expect(quiet.sent).toHaveLength(0);

    const discord = setup({ notify: "both" });
    await runAutomations(discord.input);
    expect(discord.sent[0]!.title).toBe("Brief");
  });

  it("records a failure, tells #logs, and carries on with the next automation", async () => {
    const { store, sent, input } = setup({}, async () => { throw new Error("boom"); });
    store.automations.push(automation({ id: "a2", name: "Bad", trigger: { kind: "schedule", cron: "x" } }));
    store.automations.push(automation({ id: "a3", action: "gone" }));
    store.automations.push(automation({ id: "a4", action: "toString" }));
    const lines = await runAutomations(input);
    expect(store.runs.map((r) => [r.status, r.summary])).toEqual([
      ["failed", "Failed: boom"], ["failed", "Failed: no job named gone"], ["failed", "Failed: no job named toString"],
    ]);
    expect(sent[0]).toMatchObject({ target: { channel: "logs" }, body: "Failed: boom" });
    expect(lines[1]).toContain("Bad: could not run");
  });

  it("never runs past a gate, and a lost Discord post is not a clean run", async () => {
    let ran = false;
    const gated = setup({ gate: "before_send" }, async () => { ran = true; return { summary: "x" }; });
    await runAutomations(gated.input);
    expect(ran).toBe(false);
    expect(gated.store.runs[0]!.status).toBe("failed");

    const down = setup({ notify: "discord" });
    down.discordDown();
    await runAutomations(down.input);
    expect(down.store.runs[0]).toMatchObject({ status: "failed", summary: "hi · Discord post failed: Discord answered 500" });
  });

  it("leaves Discord out when its switch is off, and only then", async () => {
    const { store, sent, input } = setup({ notify: "both", probationUntil: null });
    store.settings = { discord_off: ["reports"] };
    await runAutomations(input);
    expect(sent).toEqual([]);
    expect(store.runs[0]).toMatchObject({ status: "succeeded", summary: "hi" });

    // A failure is a problem, not a report, so its own switch counts.
    const failing = setup({ notify: "both" }, async () => { throw new Error("no"); });
    failing.store.settings = { discord_off: ["reports"] };
    await runAutomations(failing.input);
    expect(failing.sent).toHaveLength(1);

    const unread = setup({ notify: "both" });
    unread.store.getSettings = async () => { throw new Error("down"); };
    await runAutomations(unread.input);
    expect(unread.sent).toHaveLength(1);
  });

  it("carries out a requested run even when switched off, but never a finished one", async () => {
    const { store, input } = setup({ enabled: false });
    store.runs.push(automationRun());
    await runRequested(input, "run_1");
    expect(store.runs[0]!.status).toBe("succeeded");
    expect(await runRequested(input, "run_1")).toContain("nothing to do");
    expect(await runRequested(input, "nope")).toContain("nothing to do");
  });
});

describe("engine.check", () => {
  it("names the connections that are down", async () => {
    const store = new FakeStore();
    store.connections = [connection({ status: "ok" }), connection({ id: "c2", label: "Vercel", status: "failing" })];
    const { summary } = await AUTOMATION_ACTIONS["engine.check"]!.run({ automation: automation(), event: null, store, now: NOW, secret: () => undefined });
    expect(summary).toBe("1 of 2 connections syncing, not syncing: Vercel · 0 of 0 projects failing");
  });
});

describe("DiscordNotifier", () => {
  const SECRET = "https://discord.example/api/webhooks/1/token";
  const note = (body: string): Notification =>
    ({ target: { channel: "logs" }, severity: "info", title: "T", body, url: null });

  it("keeps within Discord's limit and pings nobody", async () => {
    let sent: { content: string; allowed_mentions: unknown } | undefined;
    const notifier = new DiscordNotifier({
      webhookUrl: async () => SECRET,
      fetch: async (_url, init) => { sent = JSON.parse(String(init!.body)); return new Response('{"id":"9"}'); },
    });
    expect(await notifier.send(note("x".repeat(5000)))).toEqual({ delivered: true, externalId: "9", error: null });
    expect(sent!.content).toHaveLength(2000);
    expect(sent!.allowed_mentions).toEqual({ parse: [] });
  });

  it("attaches a file beside the message", async () => {
    let form: FormData | undefined;
    const notifier = new DiscordNotifier({
      webhookUrl: async () => SECRET,
      fetch: async (_url, init) => { form = init!.body as FormData; return new Response('{"id":"9"}'); },
    });
    await notifier.send({ ...note("x"), file: { name: "r.pdf", type: "application/pdf", bytes: new Uint8Array([1, 2]) } });
    expect(JSON.parse(String(form!.get("payload_json"))).allowed_mentions).toEqual({ parse: [] });
    expect(form!.get("files[0]")).toMatchObject({ name: "r.pdf", type: "application/pdf", size: 2 });
  });

  it("never repeats the secret address in an error", async () => {
    const down = new DiscordNotifier({
      webhookUrl: async () => SECRET,
      fetch: async (url) => { throw new Error(`error sending request for url (${url})`); },
    });
    expect((await down.send(note("x"))).error).toBe("could not reach Discord");
    const none = new DiscordNotifier({ webhookUrl: async () => null });
    expect((await none.send(note("x"))).error).toBe("no address saved for #logs");
  });
});

describe("describeTrigger", () => {
  it("reads as a person would say it", () => {
    expect(describeTrigger({ kind: "schedule", cron: "0 8 * * *" })).toBe("Daily, 8:00 AM Manila");
    expect(describeTrigger({ kind: "schedule", cron: "5 0 * * *" })).toBe("Daily, 12:05 AM Manila");
    expect(describeTrigger({ kind: "schedule", cron: "0 */6 * * *" })).toBe("0 */6 * * * (Manila)");
    expect(describeTrigger({ kind: "event", type: "deployment.error", filters: {} })).toBe("Vercel deploy failed");
  });
});
