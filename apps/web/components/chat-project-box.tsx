"use client";

/** The box over the chat list: pick where chats go, name a project, or delete one. */

import { useEffect, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/app/actions.ts";
import { FIELD, QUIET, SOLID } from "./bits.tsx";

export interface ChatProject { id: string; name: string }

export type ProjectQuestion =
  | { kind: "move"; chat: string; title: string }
  | { kind: "delete-chat"; chat: string; title: string }
  /** Null makes a new one. */
  | { kind: "name"; project: ChatProject | null }
  | { kind: "delete"; project: ChatProject };

export function ChatProjectBox({ question, projects, onMove, onName, onDelete, onDeleteChat, onClose }: {
  question: ProjectQuestion;
  projects: ChatProject[];
  onMove: (chat: string, project: string | null) => void;
  /** Makes or renames one; the chat given goes into it. */
  onName: (name: string, project: string | null, chat: string | null) => Promise<ActionResult>;
  onDelete: (project: ChatProject) => Promise<ActionResult>;
  onDeleteChat: (chat: string) => Promise<ActionResult>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!box.current?.open) box.current?.showModal(); }, []);
  const close = () => box.current?.close();
  // It stays open when something went wrong, so what was typed is not lost.
  const run = (action: () => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await action();
      if (result.ok) close();
      else setError(result.error ?? "That did not go through. Try again.");
    });
  };
  const title = question.kind === "move" ? `Move “${question.title}” to`
    : question.kind === "delete-chat" ? `Delete “${question.title}”?`
    : question.kind === "delete" ? `Delete “${question.project.name}”?`
    : question.project ? "Rename project" : "New project";

  return (
    <dialog
      ref={box} aria-label={question.kind === "move" ? "Move to a project" : title} onClose={onClose}
      onClick={(e) => { if (e.target === box.current) close(); }}
      className="m-auto max-h-[80dvh] w-[min(380px,calc(100vw-32px))] overflow-y-auto rounded-[14px] border border-line-strong bg-card p-0 text-ink backdrop:bg-black/60"
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <h2 className="m-0 min-w-0 flex-1 text-[15px] font-semibold [overflow-wrap:anywhere]">{title}</h2>
          <button type="button" onClick={close} className={QUIET}>Cancel</button>
        </div>
        {question.kind === "move" ? (
          <div className="flex flex-col">
            {[...projects, { id: null, name: "No project" }].map((p) => (
              <button
                key={p.id ?? "none"} type="button" disabled={busy}
                onClick={() => { close(); onMove(question.chat, p.id); }}
                className="rounded-[8px] bg-transparent px-3 py-2.5 text-left text-[14px] text-ink [overflow-wrap:anywhere] hover:bg-card-raised"
              >
                {p.name}
              </button>
            ))}
          </div>
        ) : null}
        {question.kind === "delete" ? (
          <>
            <p className="m-0 text-[13px] text-muted">Its chats are kept. They go back to No project.</p>
            <button type="button" disabled={busy} onClick={() => run(() => onDelete(question.project))} className={SOLID}>Delete project</button>
          </>
        ) : question.kind === "delete-chat" ? (
          <>
            <p className="m-0 text-[13px] text-muted">
              Its messages and files are deleted for good. Tasks made from it stay, and what it cost still counts for this month.
            </p>
            <button type="button" disabled={busy} onClick={() => run(() => onDeleteChat(question.chat))} className={SOLID}>Delete chat</button>
          </>
        ) : (
          <form
            className={`flex flex-col gap-2 ${question.kind === "move" ? "border-t border-line pt-3" : ""}`}
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("name"));
              run(() => question.kind === "move" ? onName(name, null, question.chat) : onName(name, question.project?.id ?? null, null));
            }}
          >
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              {question.kind === "move" ? "Or a new project" : "Name"}
              <input
                name="name" required maxLength={60} autoComplete="off" autoFocus={question.kind === "name"}
                defaultValue={question.kind === "name" ? question.project?.name : ""}
                className={`${FIELD} text-[16px]`}
              />
            </label>
            <button type="submit" disabled={busy} className={SOLID}>
              {question.kind === "move" ? "Create and move" : question.project ? "Save" : "Create project"}
            </button>
          </form>
        )}
        {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
      </div>
    </dialog>
  );
}
