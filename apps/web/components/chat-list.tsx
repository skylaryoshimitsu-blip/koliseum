"use client";

/**
 * The conversations column: search, a project filter, and the chats in a folder
 * per project, or as one list while searching.
 *
 * What is being searched for lives in the address (?q= and ?project=), so it
 * survives opening one of the results.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { chatFolders, type ChatFilter, type ChatListRow, type ChatModelRow } from "@koliseum/core";
import { moveChats } from "@/app/actions.ts";
import type { ShellProject } from "./shell.tsx";
import { FIELD, SOLID, sinceWords } from "./bits.tsx";
import { FoldIcon } from "./folds.tsx";
import { chatHref, modelLabel } from "./chat-words.ts";

const TYPING_MS = 300;
/** How many chats search_chats returns at most. */
const LIST_LIMIT = 200;

export function ChatList({ rows, filter, projects, models, openId, now, onOpen, onHide }: {
  rows: ChatListRow[];
  filter: ChatFilter;
  projects: ShellProject[];
  models: ChatModelRow[];
  openId: string | null;
  now: string;
  /** A chat was picked; on a phone the list then makes way for it. */
  onOpen: () => void;
  onHide: () => void;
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

  // The chats ticked to be moved; null while not picking.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [moving, move] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const folders = chatFolders(rows, projects);
  const openIn = folders.find((f) => f.rows.some((c) => c.id === openId))?.project?.id;
  const shared = {
    filter, projects, models, openId, now, onOpen, picked,
    onPick: (id: string) => setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    }),
  };

  return (
    <>
      <div className="flex items-center gap-2">
        <Link
          href={chatHref("/chat", { query: "", project: filter.project })}
          onClick={onOpen}
          className="flex-1 rounded-[8px] bg-accent px-3 py-2 text-center text-[13px] font-semibold text-ground hover:bg-accent-bright hover:text-ground"
        >
          New chat
        </Link>
        <button type="button" onClick={onHide} aria-label="Hide chats" title="Hide chats" className="rounded-[8px] bg-transparent p-1.5 text-muted hover:bg-card hover:text-ink">
          <FoldIcon />
        </button>
      </div>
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
      {picked ? (
        <MoveBar
          count={picked.size} projects={projects} moving={moving} onDone={() => { setPicked(null); setError(null); }}
          onMove={(project) => {
            setError(null);
            move(async () => {
              const result = await moveChats([...picked], project);
              if (result.ok) setPicked(null); else setError(result.error ?? "Could not move them.");
              router.refresh();
            });
          }}
        />
      ) : rows.length > 0 ? (
        <button type="button" onClick={() => setPicked(new Set())} className="self-start bg-transparent px-2 text-[12px] text-muted hover:text-ink">
          Move chats to a project
        </button>
      ) : null}
      {error ? <p role="alert" className="m-0 px-2 text-[12px] text-bad">{error}</p> : null}
      <div aria-busy={searching} className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${searching ? "opacity-60" : ""}`}>
        {rows.length === 0 ? (
          <p className="m-0 px-2 text-[13px] text-muted">{filtered ? "No chats match." : "No chats yet."}</p>
        ) : filtered ? rows.map((c) => <Row key={c.id} chat={c} named {...shared} />) : folders.map(({ project, rows: inside }) => (
          <details key={project?.id ?? "none"} open={project ? project.id === openIn : !openIn} className="flex-none">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-[8px] px-2 py-2 text-[13px] font-semibold hover:bg-card [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="text-faint transition-transform [details[open]_&]:rotate-90">›</span>
              <span className="min-w-0 truncate">{project?.name ?? "No project"}</span>
              {/* Past the limit older chats are missing, so a count would be wrong. */}
              {rows.length < LIST_LIMIT ? <span className="ml-auto text-[11px] font-normal text-faint">{inside.length}</span> : null}
            </summary>
            <div className="mb-1 flex flex-col gap-0.5 pl-2">
              {inside.map((c) => <Row key={c.id} chat={c} named={false} {...shared} />)}
            </div>
          </details>
        ))}
        {rows.length === LIST_LIMIT ? (
          <p className="m-0 px-2.5 py-2 text-[12px] text-muted">Showing the newest {LIST_LIMIT}. Search to find older chats.</p>
        ) : null}
      </div>
      <Link href="/chat/import" className="px-2 text-[12px]">Import old chats</Link>
    </>
  );
}

/** One chat: a link to it, or a tick box while picking chats to move. */
function Row({ chat: c, named, filter, projects, models, openId, now, onOpen, picked, onPick }: {
  chat: ChatListRow;
  /** Says which project it is in; inside a folder that is plain already. */
  named: boolean;
  filter: ChatFilter;
  projects: ShellProject[];
  models: ChatModelRow[];
  openId: string | null;
  now: string;
  onOpen: () => void;
  picked: Set<string> | null;
  onPick: (id: string) => void;
}) {
  const project = named && !filter.project ? projects.find((p) => p.id === c.project_id)?.name : null;
  const filed = [project, ...c.tags.map((t) => `#${t.replaceAll(" ", "-")}`)].filter(Boolean).join(" ");
  const words = (
    <>
      <span className="truncate text-ink">{c.title}</span>
      {filter.query && c.snippet ? (
        <span className="line-clamp-2 text-[12px] text-muted [overflow-wrap:anywhere]">{c.snippet}</span>
      ) : null}
      {filed ? <span className="truncate text-[11px] text-muted">{filed}</span> : null}
      <span className="truncate text-[11px] text-faint">
        {c.source === "koliseum" ? "" : "Imported · "}{modelLabel(models, c.model_id, c.source)} · {sinceWords(c.updated_at, new Date(now))}
      </span>
    </>
  );
  if (picked) {
    return (
      <label className="flex cursor-pointer items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] hover:bg-card">
        <input type="checkbox" checked={picked.has(c.id)} onChange={() => onPick(c.id)} className="mt-0.5 size-4 flex-none accent-accent" />
        <span className="flex min-w-0 flex-col gap-0.5">{words}</span>
      </label>
    );
  }
  return (
    <Link
      href={chatHref(`/chat/${c.id}`, filter)}
      onClick={onOpen}
      aria-current={c.id === openId ? "page" : undefined}
      className={`flex flex-col gap-0.5 rounded-[8px] px-2.5 py-2 text-[13px] ${
        c.id === openId ? "bg-card-raised" : "hover:bg-card"
      }`}
    >
      {words}
    </Link>
  );
}

function MoveBar({ count, projects, moving, onMove, onDone }: {
  count: number; projects: ShellProject[]; moving: boolean; onMove: (project: string | null) => void; onDone: () => void;
}) {
  const [to, setTo] = useState("");
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-line p-2.5">
      <span className="text-[12px] text-muted">{count === 0 ? "Tick the chats to move." : `${count} ticked`}</span>
      <select aria-label="Move to" value={to} onChange={(e) => setTo(e.target.value)} className={`${FIELD} min-w-0`}>
        <option value="" disabled>Move to…</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value="none">No project</option>
      </select>
      <div className="flex gap-2">
        <button type="button" disabled={moving || count === 0 || to === ""} onClick={() => onMove(to === "none" ? null : to)} className={SOLID}>
          {moving ? "Moving…" : "Move"}
        </button>
        <button type="button" disabled={moving} onClick={onDone} className="bg-transparent px-2 text-[13px] text-muted">Cancel</button>
      </div>
    </div>
  );
}
