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
