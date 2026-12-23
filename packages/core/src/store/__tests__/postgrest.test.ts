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
