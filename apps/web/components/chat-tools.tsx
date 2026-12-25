"use client";

/** What can be done with a chat besides talking: file it, brief it, hand it on. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import type { ChatSpecRow, ConversationRow, MessageRow, TaskAgentRow } from "@koliseum/core";
import { organiseChat, sendAsSpec, setChatContext, type ActionResult } from "@/app/actions.ts";
import { TaskAgent } from "./agent-work.tsx";
import type { ShellProject } from "./shell.tsx";
import { clockWords } from "./bits.tsx";

const FIELD = "min-w-0 rounded-[8px] border border-line-strong bg-field px-2 py-1 text-[12px] text-ink";
const LINK = "border-0 bg-transparent p-0 text-[12px] text-accent hover:text-accent-bright disabled:opacity-50";

/** The linked project, tags and project context of a saved chat. */
export function ChatDetails({ chat, projects }: { chat: ConversationRow; projects: ShellProject[] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [project, showProject] = useOptimistic(chat.project_id);
  const tags = chat.tags.join(", ");

  const run = (action: () => Promise<ActionResult>, optimistic?: () => void) => {
    setError(null);
    start(async () => {
      optimistic?.();
      const result = await action();
      if (!result.ok) setError(result.error ?? "That could not be saved. Try again.");
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-5 py-2 text-[12px] text-muted">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <ProjectPicker
          projects={projects}
          value={project}
          disabled={busy}
          onPick={(id) => run(() => organiseChat(chat.id, id, chat.tags), () => showProject(id))}
        />
        <label className="flex min-w-0 items-center gap-2">
          Tags
          <input
            key={tags}
            defaultValue={tags}
            placeholder="pricing, ideas"
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const next = e.currentTarget.value;
              if (next.trim() !== tags) run(() => organiseChat(chat.id, chat.project_id, next.split(",")));
            }}
            className={FIELD}
          />
        </label>
        {chat.context ? (
          <span className="flex flex-wrap gap-x-3">
            <span className="text-good">
              Project context added{chat.context_at ? ` ${clockWords(chat.context_at, "Asia/Manila")}` : ""}
            </span>
            <button type="button" disabled={busy} className={LINK} onClick={() => run(() => setChatContext(chat.id, true))}>
              Refresh
            </button>
            <button type="button" disabled={busy} className={LINK} onClick={() => run(() => setChatContext(chat.id, false))}>
              Remove
            </button>
          </span>
        ) : chat.project_id ? (
          <button type="button" disabled={busy} className={LINK} onClick={() => run(() => setChatContext(chat.id, true))}>
            Add project context
          </button>
        ) : null}
      </div>
      {chat.context ? (
        <details>
          <summary className="cursor-pointer">What the model is told about this project</summary>
          <pre className="mt-1.5 mb-0 max-h-48 overflow-y-auto font-mono text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere]">
            {chat.context}
          </pre>
        </details>
      ) : null}
      {error ? <p role="alert" className="m-0 text-bad">{error}</p> : null}
    </div>
  );
}

/** The same choices before a chat exists; they are saved with its first message. */
export function NewChatDetails({ projects, project, withContext, onProject, onContext }: {
  projects: ShellProject[];
  project: string | null;
  withContext: boolean;
  onProject: (id: string | null) => void;
  onContext: (on: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-5 py-2 text-[12px] text-muted">
      <ProjectPicker projects={projects} value={project} onPick={onProject} />
      {project ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={withContext} onChange={(e) => onContext(e.target.checked)} />
          Add project context
        </label>
      ) : null}
    </div>
  );
}

function ProjectPicker({ projects, value, disabled, onPick }: {
  projects: ShellProject[];
  value: string | null;
  disabled?: boolean;
  onPick: (id: string | null) => void;
}) {
  return (
    <label className="flex min-w-0 items-center gap-2">
      Linked to
      <select aria-label="Linked to" value={value ?? ""} disabled={disabled} onChange={(e) => onPick(e.target.value || null)} className={FIELD}>
        <option value="">Nothing</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  );
}

/** Under a reply: send it as a spec, or where the one already sent stands. */
export function SpecAction({ message, spec, task, chatTitle }: {
  message: MessageRow;
  spec: ChatSpecRow | undefined;
  /** Once the spec is approved. */
  task: TaskAgentRow | undefined;
  chatTitle: string;
}) {
  const [open, setOpen] = useState(false);
  if (spec && spec.decision !== "rejected") {
    return (
      <div className="mt-2 text-[12px] text-good">
        {task
          ? <><p className="mt-0 mb-2">Spec approved.</p><TaskAgent task={task} /></>
          : <>Spec made. <Link href="/#waiting">Approve it on Home</Link></>}
      </div>
    );
  }
  return (
    <div className="mt-2">
      <button type="button" className={LINK} onClick={() => setOpen(true)}>
        {spec ? "Rejected. Send to agent again" : "Send to agent as spec"}
      </button>
      {open ? <SpecDialog message={message} chatTitle={chatTitle} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function SpecDialog({ message, chatTitle, onClose }: { message: MessageRow; chatTitle: string; onClose: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const heading = /^#{1,3}\s+(.+)$/m.exec(message.content)?.[1]?.replace(/[*_`]/g, "").trim();

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-label="Send to agent as spec"
      className="m-auto w-[min(640px,calc(100vw-32px))] rounded-[12px] border border-line-strong bg-panel p-5 text-ink backdrop:bg-black/60"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setError(null);
          start(async () => {
            const result = await sendAsSpec(message.id, String(form.get("title")), String(form.get("spec")));
            if (!result.ok) return setError(result.error ?? "That could not be sent. Try again.");
            onClose();
            router.refresh();
          });
        }}
      >
        <h2 className="m-0 text-[16px] font-bold">Send to agent as spec</h2>
        <p className="m-0 text-[13px] text-muted">
          This makes a task and asks for your approval on Home. It does not start the agent.
        </p>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          Title
          <input name="title" required maxLength={200} defaultValue={(heading ?? chatTitle).slice(0, 200)} className={`${FIELD} text-[14px]`} />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          Spec
          <textarea name="spec" required maxLength={50_000} rows={12} defaultValue={message.content} className={`${FIELD} resize-y text-[13px]`} />
        </label>
        {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="rounded-[8px] border border-line-strong bg-card px-3 py-2 text-[13px] text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[8px] border-0 bg-accent px-3 py-2 text-[13px] font-semibold text-ground disabled:opacity-50"
          >
            {busy ? "Sending…" : "Send for approval"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
