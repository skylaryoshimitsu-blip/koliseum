import { describe, expect, it } from "vitest";
import { batches, readExport, type ImportedChat } from "../index.ts";

const node = (id: string, parent: string | null, message: object | null, children: string[] = []) => ({ id, parent, message, children });
const said = (role: string, text: string, over: object = {}) => ({
  author: { role }, create_time: 1_700_000_000, content: { content_type: "text", parts: [text] }, recipient: "all", metadata: {}, ...over,
});

describe("readExport", () => {
  it("reads a Claude conversation, keeping only what was said", () => {
    const result = readExport([{
      uuid: "c1", name: "Pricing", created_at: "2025-01-01T00:00:00Z", updated_at: "2025-01-02T00:00:00Z",
      chat_messages: [
        { sender: "human", text: "Look at this", created_at: "2025-01-01T00:00:01Z", attachments: [{ file_name: "costs.csv" }], files: [{ file_name: "a.png" }] },
        { sender: "assistant", text: "old copy", content: [
          { type: "thinking", thinking: "SECRET" }, { type: "text", text: "First." }, { type: "tool_use", name: "x", input: {} }, { type: "text", text: "Second." },
        ] },
        { sender: "human", text: "", content: [{ type: "tool_result", content: "SECRET" }] },
      ],
    }]);
    expect(result).toEqual({ source: "claude", empty: 0, chats: [{
      id: "c1", title: "Pricing", created_at: "2025-01-01T00:00:00.000Z", updated_at: "2025-01-02T00:00:00.000Z",
      messages: [
        { role: "user", content: "Look at this\n\n[Attached: costs.csv, a.png]", model: null, created_at: "2025-01-01T00:00:01.000Z" },
        { role: "assistant", content: "First.\n\nSecond.", model: null, created_at: "2025-01-01T00:00:00.000Z" },
      ],
    }] });
  });

  it("follows the ChatGPT branch that was on screen, without tools or hidden messages", () => {
    const result = readExport([{
      conversation_id: "g1", title: "Trip", create_time: 1_700_000_000.5, update_time: 1_700_000_100, current_node: "f",
      mapping: {
        root: node("root", null, null, ["s"]),
        s: node("s", "root", said("system", "SECRET"), ["a", "old"]),
        old: node("old", "s", said("user", "abandoned edit")),
        a: node("a", "s", said("user", "", { content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer" }, "Where is this?"] }, metadata: { attachments: [{ name: "beach.jpg" }] } }), ["b"]),
        b: node("b", "a", said("assistant", "search(beach)", { recipient: "browser" }), ["c"]),
        c: node("c", "b", said("tool", "SECRET"), ["d"]),
        d: node("d", "c", said("assistant", "SECRET", { content: { content_type: "thoughts", thoughts: [] } }), ["e"]),
        e: node("e", "d", said("user", "SECRET", { metadata: { is_visually_hidden_from_conversation: true } }), ["f"]),
        f: node("f", "e", said("assistant", "Palawan\ue200cite\ue202turn0search1\ue201.", { metadata: { model_slug: "gpt-4o" } })),
      },
    }])!;
    expect(result.source).toBe("chatgpt");
    expect(result.chats[0]!.created_at).toBe("2023-11-14T22:13:20.500Z");
    expect(result.chats[0]!.messages.map((m) => [m.role, m.content, m.model])).toEqual([
      ["user", "Where is this?\n\n[Attached: beach.jpg]", null], ["assistant", "Palawan.", "gpt-4o"],
    ]);
  });

  it("survives missing titles, dates, current_node and loops", () => {
    const result = readExport([
      { id: "g2", title: null, mapping: { x: node("x", "y", said("user", "first line\nsecond"), ["y"]), y: node("y", "x", said("assistant", "ok")) } },
      { id: "g3", title: "nothing", mapping: {} },
      null,
    ])!;
    expect(result.empty).toBe(2);
    expect(result.chats[0]).toMatchObject({ id: "g2", title: "first line" });
    expect(result.chats[0]!.messages).toHaveLength(2);
  });

  it("removes characters Postgres cannot store and keeps emoji", () => {
    const text = readExport([{ uuid: "c", name: "", chat_messages: [{ sender: "human", text: "a\u0000b \ud83d x 🎉" }] }])!.chats[0]!;
    expect(text.messages[0]!.content).toBe("ab \ufffd x 🎉");
  });

  it("does not take another file for an export", () => {
    for (const other of [{}, [], null, "x", [{ email: "a@b.c" }]]) expect(readExport(other)).toBeNull();
  });
});

describe("batches", () => {
  const chat = (n: number): ImportedChat => ({ id: `${n}`, title: "", created_at: "", updated_at: "", messages: [{ role: "user", content: "x".repeat(n), model: null, created_at: "" }] });
  it("keeps requests small, sends a long chat alone, loses none", () => {
    expect(batches([4, 5, 3, 50, 1].map(chat), 10).map((b) => b.map((c) => c.id))).toEqual([["4", "5"], ["3"], ["50"], ["1"]]);
    expect(batches([])).toEqual([]);
  });
});
