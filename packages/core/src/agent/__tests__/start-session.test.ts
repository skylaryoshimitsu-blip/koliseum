import { describe, expect, it, vi } from "vitest";
import { startSession, taskText } from "../start-session.ts";
import { turnOf } from "../go-live.ts";

const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_abc/fire";
const started = { type: "routine_fire", claude_code_session_id: "session_1", claude_code_session_url: "https://claude.ai/code/session_1" };

function run(answer: () => Promise<Response>, over: Partial<Parameters<typeof startSession>[0]> = {}) {
  const fetch = vi.fn(answer);
  return { fetch, result: startSession({ fireUrl: FIRE_URL, token: "token-value", task: " Do it ", fetch: fetch as never, ...over }) };
}
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe("startSession", () => {
  it("sends the task once and returns the session", async () => {
    const { fetch, result } = run(json(200, started));
    expect(await result).toEqual({ ok: true, sessionId: "session_1", sessionUrl: started.claude_code_session_url });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(FIRE_URL);
    // Not text: Deno's fetch can send that twice when a connection drops.
    expect(init.body).toBeInstanceOf(ReadableStream);
    expect(await new Response(init.body).json()).toEqual({ text: "Do it" });
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer token-value");
  });

  it.each([
    "https://example.com/v1/claude_code/routines/trig_abc/fire",
    "http://api.anthropic.com/v1/claude_code/routines/trig_abc/fire",
    "https://api.anthropic.com.example.com/v1/claude_code/routines/trig_abc/fire",
    "https://api.anthropic.com/v1/messages",
  ])("never sends the token to %s", async (fireUrl) => {
    const { fetch, result } = run(json(200, started), { fireUrl });
    expect(await result).toMatchObject({ ok: false, mayHaveStarted: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses an empty or oversized task", async () => {
    for (const task of ["  ", "x".repeat(65_537)]) {
      const { fetch, result } = run(json(200, started), { task });
      expect(await result).toMatchObject({ ok: false, mayHaveStarted: false });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it("passes on the reason for a refusal", async () => {
    const { fetch, result } = run(json(401, { error: { type: "authentication_error", message: "bad token" } }));
    expect(await result).toEqual({ ok: false, mayHaveStarted: false, error: "Claude Code answered 401 authentication_error: bad token" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not try again when it can't tell whether a session started", async () => {
    for (const answer of [json(503, {}), json(200, {}), async () => { throw new Error("timeout"); }]) {
      const { fetch, result } = run(answer);
      expect(await result).toMatchObject({ ok: false, mayHaveStarted: true });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
});

describe("taskText", () => {
  const task = { repo: "me/bakery", title: "Opening hours", spec: "Show the hours.", changes: null, pull_url: null };

  it("gives a new task its spec, and how to hand over SQL", () => {
    const text = taskText(task);
    expect(text).toMatch(/^Repo: me\/bakery\nTask: Opening hours\n/);
    expect(text).toMatch(/\n\nShow the hours\.$/);
    // go-live.ts reads these lines back.
    for (const [line, turn] of [["before the merge", "before"], ["after the merge", "after"], ["check: Every item on the menu has a price", "check"], ["not run", "never"]] as const) {
      expect(text).toContain(`\n-- Go live: ${line}\n`);
      expect(turnOf(`-- Go live: ${line}\nselect 1;`)).toBe(turn);
    }
  });

  it("names the pull request to carry on with, and puts the changes before the spec", () => {
    const text = taskText({ ...task, changes: "Use a 24-hour clock.", pull_url: "https://github.com/me/bakery/pull/7" });
    expect(text).toContain("\nContinue pull request: https://github.com/me/bakery/pull/7\n");
    expect(text.indexOf("Use a 24-hour clock.")).toBeLessThan(text.indexOf("Show the hours."));
  });

  it("lists the files before the spec, and leaves merging and live SQL to Golden", () => {
    const text = taskText({ ...task, files: [{ name: "hand off.zip", size: 1200, url: "https://x.example/sign/a?token=t" }] });
    expect(text).toContain('- "hand off.zip", 1200 bytes: https://x.example/sign/a?token=t');
    expect(text).toContain("To go live");
    expect(text.indexOf("hand off.zip")).toBeLessThan(text.indexOf("Show the hours."));
  });
});
