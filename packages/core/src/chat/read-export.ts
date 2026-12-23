/**
 * Reads the conversations out of a Claude or ChatGPT data export.
 *
 * Neither provider documents the format, so this takes what it recognises and
 * leaves the rest: only what was said is kept, never tool calls, the model's
 * thinking or hidden system messages. Files are not in the text; their names are.
 */

import type { Timestamp } from "../types.ts";

export type ImportSource = "claude" | "chatgpt";

export interface ImportedMessage {
  role: "user" | "assistant";
  content: string;
  model: string | null;
  created_at: Timestamp;
}

export interface ImportedChat {
  id: string;
  title: string;
  created_at: Timestamp;
  updated_at: Timestamp;
  messages: ImportedMessage[];
}

export interface ExportFile {
  source: ImportSource;
  chats: ImportedChat[];
  /** Conversations with nothing readable in them. */
  empty: number;
}

type Loose = Record<string, unknown>;
const object = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? v as Loose : {});
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(object) : []);
const string = (v: unknown): string => (typeof v === "string" ? v : "");

/** Takes the parsed JSON of one conversations file; null if it is neither kind. */
export function readExport(json: unknown): ExportFile | null {
  const rows = list(json);
  const source = rows.some((r) => "chat_messages" in r) ? "claude" : rows.some((r) => "mapping" in r) ? "chatgpt" : null;
  if (!source) return null;
  const chats = rows.map(source === "claude" ? readClaude : readChatGpt).filter((c) => c !== null);
  return { source, chats, empty: rows.length - chats.length };
}

function readClaude(row: Loose): ImportedChat | null {
  const started = when(row["created_at"]);
  const messages = list(row["chat_messages"]).map((m) => {
    const blocks = list(m["content"]).filter((b) => b["type"] === "text").map((b) => string(b["text"]));
    const said = blocks.some((b) => b.trim()) ? blocks.join("\n\n") : string(m["text"]);
    return {
      role: m["sender"] === "assistant" ? "assistant" as const : "user" as const,
      content: tidy(said, [...list(m["attachments"]), ...list(m["files"])]),
      model: null,
      created_at: when(m["created_at"]) ?? started,
    };
  });
  return finish(row["uuid"], row["name"], started, when(row["updated_at"]), messages);
}

function readChatGpt(row: Loose): ImportedChat | null {
  const mapping = object(row["mapping"]);
  const started = when(row["create_time"]);

  // Edits and regenerations leave branches. The one last on screen is found by
  // walking up from current_node.
  const path: Loose[] = [];
  const seen = new Set<string>();
  let id = string(row["current_node"]) || newestLeaf(mapping);
  while (id && !seen.has(id)) {
    seen.add(id);
    const node = object(mapping[id]);
    path.unshift(object(node["message"]));
    id = string(node["parent"]);
  }

  const messages = path.flatMap((m): Draft[] => {
    const role = object(m["author"])["role"];
    const content = object(m["content"]);
    const metadata = object(m["metadata"]);
    if (role !== "user" && role !== "assistant") return [];
    if (metadata["is_visually_hidden_from_conversation"] === true) return [];
    // A reply addressed to a tool is a call to it, not something said.
    if ((string(m["recipient"]) || "all") !== "all") return [];
    if (content["content_type"] !== "text" && content["content_type"] !== "multimodal_text") return [];
    const parts = Array.isArray(content["parts"]) ? content["parts"] : [];
    const said = parts.map((p) => typeof p === "string" ? p : string(object(p)["text"])).filter((p) => p.trim()).join("\n\n");
    return [{
      role,
      // Citation marks only ChatGPT's own page can draw.
      content: tidy(said.replace(/\ue200[^\ue201]*\ue201/g, ""), list(metadata["attachments"])),
      model: role === "assistant" ? string(metadata["model_slug"]) || null : null,
      created_at: when(m["create_time"]) ?? started,
    }];
  });
  return finish(row["conversation_id"] ?? row["id"], row["title"], started, when(row["update_time"]), messages);
}

function newestLeaf(mapping: Loose): string {
  let best = "", at = -1;
  for (const [id, value] of Object.entries(mapping)) {
    const node = object(value);
    const time = Number(object(node["message"])["create_time"] ?? 0);
    if (list(node["children"]).length === 0 && time > at) [best, at] = [id, time];
  }
  return best;
}

type Draft = Omit<ImportedMessage, "created_at"> & { created_at: Timestamp | null };

function finish(
  id: unknown, name: unknown, started: Timestamp | null, updated: Timestamp | null, drafts: Draft[],
): ImportedChat | null {
  const kept = drafts.filter((m) => m.content !== "");
  if (!string(id) || kept.length === 0) return null;
  const created_at = started ?? kept.find((m) => m.created_at)?.created_at ?? new Date(0).toISOString();
  return {
    id: string(id),
    title: clean(string(name)).trim() || kept[0]!.content.split("\n")[0]!.slice(0, 80),
    created_at,
    updated_at: updated ?? kept.at(-1)!.created_at ?? created_at,
    messages: kept.map((m) => ({ ...m, created_at: m.created_at ?? created_at })),
  };
}

/** ISO text from Claude, seconds since 1970 from ChatGPT. */
function when(value: unknown): Timestamp | null {
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(string(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function tidy(said: string, files: Loose[]): string {
  const names = files.map((f) => string(f["file_name"]) || string(f["name"])).filter(Boolean);
  return clean([said.trim(), names.length ? `[Attached: ${names.join(", ")}]` : ""].filter(Boolean).join("\n\n"));
}

/** Postgres stores neither NUL nor half of a surrogate pair. */
function clean(text: string): string {
  return text.replace(/\u0000/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
}

/** Splits chats into requests of about this many characters; a longer chat goes alone. */
export function batches(chats: ImportedChat[], limit = 1_000_000): ImportedChat[][] {
  const out: ImportedChat[][] = [];
  let size = 0;
  for (const chat of chats) {
    const length = chatSize(chat);
    if (out.length === 0 || size + length > limit || out.at(-1)!.length >= 200) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(chat);
    size += length;
  }
  return out;
}

export function chatSize(chat: ImportedChat): number {
  return chat.messages.reduce((sum, m) => sum + m.content.length, 0);
}
