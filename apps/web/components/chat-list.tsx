"use client";

/**
 * The conversations column: search, a project filter, and the chats they leave.
 *
 * What is being searched for lives in the address (?q= and ?project=), so it
 * survives opening one of the results.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import type { ChatFilter, ChatListRow, ChatModelRow } from "@koliseum/core";
import type { ShellProject } from "./shell.tsx";
import { sinceWords } from "./bits.tsx";
import { chatHref, modelLabel } from "./chat-words.ts";

const TYPING_MS = 300;
/** How many chats search_chats returns at most. */
const LIST_LIMIT = 200;

export function ChatList({ rows, filter, projects, models, openId, now, onOpen }: {
  rows: ChatListRow[];
  filter: ChatFilter;
  projects: ShellProject[];
  models: ChatModelRow[];
  openId: string | null;
  now: string;
  /** A chat was picked; on a phone the list then makes way for it. */
  onOpen: () => void;
}) {
  const router = useRouter();
  const path = usePathname();
  const [searching, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const apply = (next: ChatFilter) => {
    clearTimeout(timer.current);
    start(() => router.replace(chatHref(path, next)));
  };
  const typed = () => input.current?.value.trim() ?? "";
  const filtered = filter.query !== "" || filter.project !== null;

  return (
    <>
      <Link
        href={chatHref("/chat", { query: "", project: filter.project })}
        onClick={onOpen}
        className="rounded-[8px] bg-accent px-3 py-2 text-center text-[13px] font-semibold text-ground! hover:bg-accent-bright"
      >
        New chat
      </Link>
      <input
        ref={input}
        type="search"
        defaultValue={filter.query}
        onChange={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => apply({ ...filter, query: typed() }), TYPING_MS);
        }}
        aria-label="Search chats"
        placeholder="Search, or #tag"
        className="min-w-0 rounded-[8px] border border-line-strong bg-field px-2.5 py-1.5 text-[16px] text-ink lg:text-[13px]"
      />
      <select
        value={filter.project ?? ""}
        onChange={(e) => apply({ query: typed(), project: e.target.value || null })}
        aria-label="Show chats from"
        className="min-w-0 rounded-[8px] border border-line-strong bg-field px-2 py-1.5 text-[13px] text-ink"
      >
        <option value="">All projects</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <div aria-busy={searching} className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${searching ? "opacity-60" : ""}`}>
        {rows.length === 0 ? (
          <p className="m-0 px-2 text-[13px] text-muted">{filtered ? "No chats match." : "No chats yet."}</p>
        ) : rows.map((c) => {
          const project = filter.project ? null : projects.find((p) => p.id === c.project_id)?.name;
          const filed = [project, ...c.tags.map((t) => `#${t.replaceAll(" ", "-")}`)].filter(Boolean).join(" ");
          return (
            <Link
              key={c.id}
              href={chatHref(`/chat/${c.id}`, filter)}
              onClick={onOpen}
              aria-current={c.id === openId ? "page" : undefined}
              className={`flex flex-col gap-0.5 rounded-[8px] px-2.5 py-2 text-[13px] ${
                c.id === openId ? "bg-card-raised" : "hover:bg-card"
              }`}
            >
              <span className="truncate text-ink">{c.title}</span>
              {filter.query && c.snippet ? (
                <span className="line-clamp-2 text-[12px] text-muted [overflow-wrap:anywhere]">{c.snippet}</span>
              ) : null}
              {filed ? <span className="truncate text-[11px] text-muted">{filed}</span> : null}
              <span className="truncate text-[11px] text-faint">
                {c.source === "koliseum" ? "" : "Imported · "}{modelLabel(models, c.model_id, c.source)} · {sinceWords(c.updated_at, new Date(now))}
              </span>
            </Link>
          );
        })}
        {rows.length === LIST_LIMIT ? (
          <p className="m-0 px-2.5 py-2 text-[12px] text-muted">Showing the newest {LIST_LIMIT}. Search to find older chats.</p>
        ) : null}
      </div>
      <Link href="/chat/import" className="px-2 text-[12px]">Import old chats</Link>
    </>
  );
}
