import { describe, expect, it } from "vitest";
import { PostgrestStore } from "../postgrest.ts";
import { resource } from "../../jobs/__tests__/fake-store.ts";

describe("upsertResources", () => {
  it("never sends the owner's own choices, so a sync can't undo them", async () => {
    let sent: Record<string, unknown>[] = [];
    const store = new PostgrestStore({
      url: "https://db.example",
      serviceKey: "test",
      fetch: async (_input, init) => {
        sent = JSON.parse(String(init?.body));
        return new Response("[]");
      },
    });
    await store.upsertResources([resource()]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("hidden");
    expect(sent[0]).not.toHaveProperty("project_id");
  });
});

describe("listHealthEventsForProject", () => {
  it("leaves previews out, so they can't crowd out the live site's deploys", async () => {
    const asked: URL[] = [];
    const store = new PostgrestStore({
      url: "https://db.example",
      serviceKey: "test",
      fetch: async (input) => {
        const url = new URL(String(input));
        asked.push(url);
        return new Response(url.pathname.endsWith("/resources") ? '[{"id":"r1"}]' : "[]");
      },
    });
    await store.listHealthEventsForProject("p1", 50);
    expect(asked[1]!.searchParams.getAll("or")).toContain(
      "(payload->>target.is.null,payload->>target.neq.preview)",
    );
  });
});

describe("replaceDatabaseWarnings", () => {
  it("never writes the owner's mark, so the upsert leaves it alone", async () => {
    const sent: string[] = [];
    const store = new PostgrestStore({
      url: "https://db.test", serviceKey: "k",
      fetch: async (_input, init) => {
        if (init?.body) sent.push(String(init.body));
        return new Response(null, { status: 204 });
      },
    });
    await store.replaceDatabaseWarnings("r1", [{
      resourceId: "r1", key: "a", category: "security", severity: "warning",
      title: "T", newAt: null, checkedAt: null, safeAt: null,
    }], "2026-12-28T00:00:00Z");
    expect(Object.keys(JSON.parse(sent[0]!)[0])).not.toContain("safe_at");
  });
});
