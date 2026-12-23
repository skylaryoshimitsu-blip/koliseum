/** Small helpers the parts of the Chat screen share. */

import type { ChatFilter, ChatModelRow } from "@koliseum/core";

export function modelLabel(models: ChatModelRow[], id: string | null): string {
  return models.find((m) => m.id === id)?.label ?? id ?? "Unknown model";
}

/** Most replies cost a fraction of a cent, so small amounts keep more digits. */
export function dollars(usd: number): string {
  if (usd > 0 && usd < 0.0001) return "under $0.0001";
  return `$${usd.toFixed(usd > 0 && usd < 0.1 ? 4 : 2)}`;
}

/** An address on the Chat screen that keeps what the list is showing. */
export function chatHref(path: string, { query, project }: ChatFilter): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (project) params.set("project", project);
  return params.size ? `${path}?${params}` : path;
}
