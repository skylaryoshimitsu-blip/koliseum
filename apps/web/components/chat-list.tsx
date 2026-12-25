"use client";

/**
 * The conversations column: search, and the chats in a folder per chat project,
 * or as one list while searching.
 *
 * What is being searched for lives in the address (?q=), so it survives opening
 * one of the results.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { chatFolders, type ChatFilter, type ChatListRow, type ChatModelRow } from "@koliseum/core";
import { deleteChatProject, moveChats, saveChatProject, type ActionResult } from "@/app/actions.ts";
import { ChatProjectBox, type ChatProject, type ProjectQuestion } from "./chat-project-box.tsx";
import { QUIET, SOLID, sinceWords } from "./bits.tsx";
import { FoldIcon } from "./folds.tsx";
import { chatHref, modelLabel } from "./chat-words.ts";

const TYPING_MS = 300;
/** The kind of thing being dragged: ids of chats. */
const DRAGGED = "application/x-koliseum-chats";
/** How many chats search_chats returns at most. */
const LIST_LIMIT = 200;

export function ChatList({ rows, filter, projects, models, openId, now, onOpen, onHide }: {
  rows: ChatListRow[];
  filter: ChatFilter;
  projects: ChatProject[];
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
  const filtered = filter.query !== "";

  // The chats ticked to be moved; null while not picking.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [question, ask] = useState<ProjectQuestion | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [moving, move] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const folders = chatFolders(rows, projects);
  const openIn = folders.find((f) => f.rows.some((c) => c.id === openId))?.project?.id;
  const count = (chats: string[]) => (chats.length === 1 ? "1 chat" : `${chats.length} chats`);
  const choose = (chats: string[]) => ask({
    kind: "move", chats,
    what: chats.length === 1 ? `“${rows.find((c) => c.id === chats[0])?.title ?? "this chat"}”` : count(chats),
  });
  const say = (what: string | null) => { setError(null); setDone(what); };
  const moveTo = (chats: string[], project: string | null) => {
    say(null);
    move(async () => {
      const result = await moveChats(chats, project);
      if (result.ok) {
        setPicked(null);
        setDone(`Moved ${count(chats)} to ${projects.find((p) => p.id === project)?.name ?? "No project"}.`);
      } else setError(result.error ?? "Could not move them.");
      router.refresh();
    });
  };
  const name = async (typedName: string, project: string | null, chats: string[]): Promise<ActionResult> => {
    say(null);
    const saved = await saveChatProject(typedName, project);
    if (!saved.ok) return saved;
    const called = typedName.trim();
    setDone(project ? `Renamed to ${called}.` : `Created ${called}.`);
    if (chats.length > 0) {
      const result = await moveChats(chats, saved.id!);
      if (result.ok) { setPicked(null); setDone(`Moved ${count(chats)} to ${called}.`); }
      else setError(`The project was made, but the chats could not be moved. ${result.error ?? ""}`);
    }
    router.refresh();
    return { ok: true };
  };
  const remove = async (project: ChatProject): Promise<ActionResult> => {
    const result = await deleteChatProject(project.id);
    if (result.ok) { say(`Deleted ${project.name}.`); router.refresh(); }
    return result;
  };
  const shared = {
    filter, projects, models, openId, now, onOpen, picked, onMove: (id: string) => choose([id]),
    // Dragging a ticked chat takes the other ticked ones along.
    dragged: (id: string) => (picked?.has(id) ? [...picked] : [id]),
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
          href={"/chat"}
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
          timer.current = setTimeout(() => apply({ query: typed() }), TYPING_MS);
        }}
        aria-label="Search chats"
        placeholder="Search, or #tag"
        className="min-w-0 rounded-[8px] border border-line-strong bg-field px-2.5 py-1.5 text-[16px] text-ink lg:text-[13px]"
      />
      {picked ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line p-2.5">
          <span className="w-full text-[12px] text-muted">{picked.size === 0 ? "Tick the chats to move." : `${picked.size} selected`}</span>
          <button type="button" disabled={moving || picked.size === 0} onClick={() => choose([...picked])} className={SOLID}>Move to…</button>
          <button type="button" disabled={moving} onClick={() => setPicked(null)} className={QUIET}>Cancel</button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => ask({ kind: "name", project: null })} className={QUIET}>New project</button>
          {rows.length > 0 ? (
            <button type="button" onClick={() => { setPicked(new Set()); say(null); }} className={QUIET}>Select chats to move</button>
          ) : null}
        </div>
      )}
      <p role="status" className="m-0 px-2 text-[12px] text-good empty:hidden">{moving ? "Moving…" : done}</p>
      {error ? <p role="alert" className="m-0 px-2 text-[12px] text-bad">{error}</p> : null}
      <div aria-busy={searching} className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${searching ? "opacity-60" : ""}`}>
        {rows.length === 0 ? (
          <p className="m-0 px-2 text-[13px] text-muted">{filtered ? "No chats match." : "No chats yet."}</p>
        ) : null}
        {filtered ? rows.map((c) => <Row key={c.id} chat={c} named {...shared} />) : folders.map(({ project, rows: inside }) => (
          <details
            key={project?.id ?? "none"} open={project ? project.id === openIn : !openIn}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAGGED)) { e.preventDefault(); setOver(project?.id ?? "none"); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
            onDrop={(e) => {
              const chats = e.dataTransfer.getData(DRAGGED);
              if (!chats) return;
              e.preventDefault();
              setOver(null);
              moveTo(chats.split(","), project?.id ?? null);
            }}
            className={`flex-none rounded-[8px] ${over === (project?.id ?? "none") ? "bg-card outline-2 outline-accent" : ""}`}
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-[8px] px-2 py-2 text-[13px] font-semibold hover:bg-card [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="text-faint transition-transform [details[open]_&]:rotate-90">›</span>
              <span className={`min-w-0 truncate ${inside.length > 0 ? "" : "font-normal text-muted"}`}>{project?.name ?? "No project"}</span>
              {/* Past the limit older chats are missing, so a count would be wrong. */}
              {rows.length < LIST_LIMIT ? <span className="ml-auto text-[11px] font-normal text-faint">{inside.length}</span> : null}
            </summary>
            <div className="mb-1 flex flex-col gap-0.5 pl-2">
              {project ? (
                <div className="flex gap-3 px-2.5 pb-1 text-[11px]">
                  <button type="button" onClick={() => ask({ kind: "name", project })} aria-label={`Rename ${project.name}`} className="bg-transparent p-0 py-1 text-muted hover:text-ink">Rename</button>
                  <button type="button" onClick={() => ask({ kind: "delete", project })} aria-label={`Delete ${project.name}`} className="bg-transparent p-0 py-1 text-muted hover:text-ink">Delete</button>
                </div>
              ) : null}
              {inside.length === 0 ? <p className="m-0 px-2.5 py-1.5 text-[12px] text-faint">No chats yet. Press Move on a chat to put it here.</p> : null}
              {inside.map((c) => <Row key={c.id} chat={c} named={false} {...shared} />)}
            </div>
          </details>
        ))}
        {rows.length === LIST_LIMIT ? (
          <p className="m-0 px-2.5 py-2 text-[12px] text-muted">Showing the newest {LIST_LIMIT}. Search to find older chats.</p>
        ) : null}
      </div>
      <Link href="/chat/import" className="px-2 text-[12px]">Import old chats</Link>
      {question ? (
        <ChatProjectBox question={question} projects={projects} onMove={moveTo} onName={name} onDelete={remove} onClose={() => ask(null)} />
      ) : null}
    </>
  );
}

/** One chat: a link to it and a button to move it, or a tick box while picking several. */
function Row({ chat: c, named, filter, projects, models, openId, now, onOpen, picked, onPick, onMove, dragged }: {
  chat: ChatListRow;
  /** Says which project it is in; inside a folder that is plain already. */
  named: boolean;
  filter: ChatFilter;
  projects: ChatProject[];
  models: ChatModelRow[];
  openId: string | null;
  now: string;
  onOpen: () => void;
  picked: Set<string> | null;
  onPick: (id: string) => void;
  onMove: (id: string) => void;
  /** The chats that go along when this one is dragged. */
  dragged: (id: string) => string[];
}) {
  const project = named ? projects.find((p) => p.id === c.chat_project_id)?.name : null;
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
  const drag = {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DRAGGED, dragged(c.id).join(","));
      e.dataTransfer.effectAllowed = "move";
    },
  };
  if (picked) {
    return (
      <label {...drag} className="flex cursor-pointer items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] hover:bg-card">
        <input type="checkbox" checked={picked.has(c.id)} onChange={() => onPick(c.id)} className="mt-0.5 size-4 flex-none accent-accent" />
        <span className="flex min-w-0 flex-col gap-0.5">{words}</span>
      </label>
    );
  }
  return (
    <div {...drag} className={`flex items-start gap-1 rounded-[8px] ${c.id === openId ? "bg-card-raised" : "hover:bg-card"}`}>
      <Link
        href={chatHref(`/chat/${c.id}`, filter)}
        onClick={onOpen}
        draggable={false}
        aria-current={c.id === openId ? "page" : undefined}
        className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2 text-[13px]"
      >
        {words}
      </Link>
      <button
        type="button" onClick={() => onMove(c.id)} aria-label={`Move ${c.title}`}
        className="m-1.5 flex-none rounded-[6px] border border-line bg-transparent px-2 py-1 text-[11px] text-muted hover:border-line-strong hover:text-ink"
      >
        Move
      </button>
    </div>
  );
}
