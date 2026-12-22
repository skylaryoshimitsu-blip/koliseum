import { describe, expect, it } from "vitest";
import { SupabaseAdapter } from "../supabase.ts";
import { AdapterAuthError, AdapterRateLimitError } from "../http.ts";
import {
  fakeSleep,
  RATE_LIMIT_HEADERS,
  SB_PROJECT,
  SB_SECURITY_LINTS,
  stubFetch,
} from "./fixtures.ts";

const RESOURCE = {
  id: "r1",
  connectionId: "c3",
  provider: "supabase" as const,
  externalId: "zhdkftiljrajirtqcshi",
  name: "koliseum",
  url: "https://supabase.com/dashboard/project/zhdkftiljrajirtqcshi",
  projectId: null,
  hidden: false,
  archived: false,
  lastActivityAt: null,
};

const NO_LINTS = { body: { lints: [] } };

describe("SupabaseAdapter — normal response", () => {
  it("lists projects and lowercases the status", async () => {
    const { fetch } = stubFetch([["/v1/projects", { body: [SB_PROJECT] }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch });

    const projects = await sb.listProjects();
    expect(projects[0]).toMatchObject({
      externalId: "zhdkftiljrajirtqcshi",
      name: "koliseum",
      region: "ap-southeast-1",
      status: "active_healthy",
      postgresVersion: "17.12.0.010",
    });
  });

  it("reads both advisor endpoints as path segments", async () => {
    const { fetch, calls } = stubFetch([
      ["/advisors/security", { body: SB_SECURITY_LINTS }],
      ["/advisors/performance", NO_LINTS],
    ]);
    const sb = new SupabaseAdapter({ token: "t", fetch });

    const findings = await sb.getAdvisors("zhdkftiljrajirtqcshi");
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ level: "error", category: "security" });

    // Path segments, not ?lint_type= — confirmed against the published spec.
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.supabase.com/v1/projects/zhdkftiljrajirtqcshi/advisors/security",
      "https://api.supabase.com/v1/projects/zhdkftiljrajirtqcshi/advisors/performance",
    ]);
  });

  it("turns warnings and errors into events but drops info-level noise", async () => {
    const { fetch } = stubFetch([
      ["/advisors/security", { body: SB_SECURITY_LINTS }],
      ["/advisors/performance", NO_LINTS],
      ["/v1/projects", { body: [SB_PROJECT] }],
    ]);
    const sb = new SupabaseAdapter({ token: "t", fetch });

    const events = await sb.collectEvents(RESOURCE);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "advisor.security", severity: "critical" });
    expect(events[0]!.title).toContain("RLS disabled in public");
  });

  it("raises an event when a project is not healthy", async () => {
    const { fetch } = stubFetch([
      ["/advisors/", NO_LINTS],
      ["/v1/projects", { body: [{ ...SB_PROJECT, status: "INACTIVE" }] }],
    ]);
    const sb = new SupabaseAdapter({ token: "t", fetch });

    const events = await sb.collectEvents(RESOURCE);
    const status = events.find((e) => e.type === "project.status")!;
    expect(status.severity).toBe("warning");
    expect(status.title).toContain("inactive");
  });

  it("maps a status outside the known set to unknown", async () => {
    const { fetch } = stubFetch([["/v1/projects", { body: [{ ...SB_PROJECT, status: "WARP_DRIVE" }] }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch });
    const projects = await sb.listProjects();
    expect(projects[0]!.status).toBe("unknown");
  });
});

describe("SupabaseAdapter — empty account", () => {
  it("returns nothing for an account with no projects", async () => {
    const { fetch } = stubFetch([["/v1/projects", { body: [] }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch });
    await expect(sb.listProjects()).resolves.toEqual([]);
  });

  it("produces no events when a healthy project has no advisor findings", async () => {
    const { fetch } = stubFetch([
      ["/advisors/", NO_LINTS],
      ["/v1/projects", { body: [SB_PROJECT] }],
    ]);
    const sb = new SupabaseAdapter({ token: "t", fetch });
    await expect(sb.collectEvents(RESOURCE)).resolves.toEqual([]);
  });
});

describe("SupabaseAdapter — 429", () => {
  it("waits out the limit and then succeeds", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch } = stubFetch([
      ["/v1/projects", [
        { status: 429, headers: RATE_LIMIT_HEADERS },
        { body: [SB_PROJECT] },
      ]],
    ]);
    const sb = new SupabaseAdapter({ token: "t", fetch, sleep });
    await expect(sb.listProjects()).resolves.toHaveLength(1);
    expect(waits).toEqual([1000]);
  });

  it("gives up once the retry budget is spent", async () => {
    const { sleep } = fakeSleep();
    const { fetch } = stubFetch([["/v1/projects", { status: 429, headers: RATE_LIMIT_HEADERS }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch, sleep, maxRetries: 1 });
    await expect(sb.listProjects()).rejects.toBeInstanceOf(AdapterRateLimitError);
  });
});

describe("SupabaseAdapter — 401/403", () => {
  it("raises an auth error on 401", async () => {
    const { fetch } = stubFetch([["/v1/projects", { status: 401, body: { message: "Unauthorized" } }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch });
    await expect(sb.verify()).rejects.toBeInstanceOf(AdapterAuthError);
  });

  it("raises an auth error on 403 from the advisors endpoint", async () => {
    const { fetch } = stubFetch([["/advisors/security", { status: 403, body: {} }]]);
    const sb = new SupabaseAdapter({ token: "t", fetch });
    const error = await sb.getAdvisors("ref").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterAuthError);
    expect((error as AdapterAuthError).status).toBe(403);
  });
});
