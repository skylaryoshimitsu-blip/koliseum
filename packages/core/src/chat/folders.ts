/** The chat list as folders: one per project, then the chats without one. */

import type { ChatListRow } from "./types.ts";

export interface ChatFolder {
  /** A chat project; null for the chats without one. */
  project: { id: string; name: string } | null;
  rows: ChatListRow[];
}

/**
 * Every project has a folder, so there is one to move chats into. Those with chats
 * come first, the one used last on top; empty ones follow in the order given.
 */
export function chatFolders(rows: ChatListRow[], projects: { id: string; name: string }[]): ChatFolder[] {
  const folders = new Map<string | null, ChatFolder>();
  for (const row of rows) {
    const project = projects.find((p) => p.id === row.chat_project_id) ?? null;
    const folder = folders.get(project?.id ?? null) ?? { project, rows: [] };
    folder.rows.push(row);
    folders.set(project?.id ?? null, folder);
  }
  const used = [...folders.values()];
  return [
    ...used.filter((f) => f.project),
    ...projects.filter((p) => !folders.has(p.id)).map((project) => ({ project, rows: [] })),
    ...used.filter((f) => !f.project),
  ];
}
