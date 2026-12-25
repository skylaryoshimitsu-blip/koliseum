/** The chat list as folders: one per project, then the chats without one. */

import type { ChatListRow } from "./types.ts";

export interface ChatFolder {
  /** Null for the chats without a project. */
  project: { id: string; name: string } | null;
  rows: ChatListRow[];
}

/** Keeps the order the chats come in, so the folder used last comes first. */
export function chatFolders(rows: ChatListRow[], projects: { id: string; name: string }[]): ChatFolder[] {
  const folders = new Map<string | null, ChatFolder>();
  for (const row of rows) {
    const project = projects.find((p) => p.id === row.project_id) ?? null;
    const folder = folders.get(project?.id ?? null) ?? { project, rows: [] };
    folder.rows.push(row);
    folders.set(project?.id ?? null, folder);
  }
  const all = [...folders.values()];
  return [...all.filter((f) => f.project), ...all.filter((f) => !f.project)];
}
