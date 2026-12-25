"use client";

/** Hide a project, show it again, or delete it from Koliseum. */

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deleteProject, setProjectHidden, type ActionResult } from "@/app/actions.ts";
import { QUIET } from "./bits.tsx";

export function ProjectControls({ id, name, hidden, leave = false }: {
  id: string;
  name: string;
  hidden: boolean;
  /** On its own page, which is gone once it is deleted. */
  leave?: boolean;
}) {
  const router = useRouter();
  const box = useRef<HTMLDialogElement>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<ActionResult>, after: () => void) => {
    setError(null);
    start(async () => {
      const result = await action();
      if (!result.ok) return setError(result.error ?? "That did not go through. Try again.");
      after();
    });
  };
  const problem = error ? <p role="alert" className="m-0 w-full text-[13px] text-bad">{error}</p> : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button" disabled={busy} aria-label={`${hidden ? "Show" : "Hide"} ${name}`} className={QUIET}
        onClick={() => run(() => setProjectHidden(id, !hidden), () => router.refresh())}
      >
        {hidden ? "Show again" : "Hide"}
      </button>
      <button type="button" disabled={busy} aria-label={`Delete ${name}`} className={QUIET} onClick={() => { setError(null); box.current?.showModal(); }}>
        Delete
      </button>
      {problem}
      <dialog
        ref={box} aria-label={`Delete ${name}?`} onClose={() => setError(null)}
        onClick={(e) => { if (e.target === box.current) box.current.close(); }}
        className="m-auto max-h-[85dvh] w-[min(460px,calc(100vw-32px))] overflow-y-auto rounded-[14px] border border-line-strong bg-card p-0 text-ink backdrop:bg-black/60"
      >
        <div className="flex flex-col gap-3 p-5 text-[13px]">
          <h2 className="m-0 text-[17px] font-semibold [overflow-wrap:anywhere]">Delete {name} from Koliseum?</h2>
          <p className="m-0"><strong>Nothing is deleted on GitHub, Vercel or Supabase.</strong></p>
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-muted">
            <li>The project and its agents are deleted here. This can’t be undone.</li>
            <li>Its repos, sites and databases go to Unassigned on Home, where you can hide them or add them to another project.</li>
            <li>Its activity, runs and chats are kept, without a project.</li>
          </ul>
          <p className="m-0 text-muted">To only get it out of the way, hide it instead.</p>
          {problem}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => box.current?.close()} className={QUIET}>Cancel</button>
            <button
              type="button" disabled={busy}
              onClick={() => run(() => deleteProject(id), () => { box.current?.close(); if (leave) router.push("/projects"); router.refresh(); })}
              className="rounded-[8px] border border-bad-line bg-transparent px-3.5 py-2 text-[13px] font-semibold text-bad disabled:opacity-50"
            >
              Delete project
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
