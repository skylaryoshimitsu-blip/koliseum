import { describe, expect, it } from "vitest";
import { chatFolders, type ChatListRow } from "../index.ts";

const chat = (id: string, chat_project_id: string | null): ChatListRow => ({
  id, chat_project_id, project_id: null, title: id, tags: [], model_id: null, source: "koliseum", snippet: null,
  created_at: "2026-12-25T00:00:00Z", updated_at: "2026-12-25T00:00:00Z",
} as ChatListRow);
const PROJECTS = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }];
const show = (rows: ChatListRow[]) =>
  chatFolders(rows, PROJECTS).map((f) => [f.project?.name ?? null, f.rows.map((r) => r.id)]);

describe("chatFolders", () => {
  it("puts the project used last first and chats without one at the end, in the order they came", () => {
    expect(show([chat("1", null), chat("2", "b"), chat("3", "a"), chat("4", "b"), chat("5", null)]))
      .toEqual([["B", ["2", "4"]], ["A", ["3"]], ["C", []], [null, ["1", "5"]]]);
  });

  it("keeps a chat whose project is not known among those without one", () => {
    expect(show([chat("1", "gone")])).toEqual([["A", []], ["B", []], ["C", []], [null, ["1"]]]);
  });

  it("keeps a folder for each project without chats, but none for no project", () => {
    expect(show([chat("1", "c")])).toEqual([["C", ["1"]], ["A", []], ["B", []]]);
  });
});
