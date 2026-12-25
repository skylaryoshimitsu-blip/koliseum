"use client";

/** Lessons agents suggest, on Home. Nothing changes for any agent until one is approved here. */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LessonResult, LessonView } from "@koliseum/core";
import { Panel, QUIET, SOLID } from "./bits.tsx";
import { callFunction, wordsOf } from "@/lib/call-function.ts";

export function Lessons({ changed }: {
  /** The newest pull request event. When it changes, there may be a new lesson. */
  changed: string | null;
}) {
  const [lessons, setLessons] = useState<LessonView[]>([]);
  const [decided, setDecided] = useState<Record<number, "approve" | "reject">>({});
  const [error, setError] = useState<string | null>(null);
  /** Being decided here, or just decided: these stay, saying so, until the page is opened again. */
  const kept = useRef(new Set<number>());

  const look = useCallback(async () => {
    try {
      const waiting = await callFunction<LessonView[]>("lessons", {});
      setLessons((before) => [...before.filter((l) => kept.current.has(l.number) && !waiting.some((w) => w.number === l.number)), ...waiting]
        .sort((x, y) => x.number - y.number));
      setError(null);
    } catch (e) {
      setError(wordsOf(e));
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(look, 0);
    return () => clearTimeout(timer);
  }, [look, changed]);

  if (lessons.length === 0 && !error) return null;
  const waiting = lessons.filter((l) => !decided[l.number]).length;
  return (
    <Panel title="Lessons" action={waiting > 0 ? <span className="text-[12px] text-faint">{waiting} to decide</span> : null}>
      {lessons.length > 0 ? (
        <p className="mt-0 mb-3 text-[13px] text-muted">
          Suggested by agents from their own work. Agents follow a lesson only after you approve it.
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0 empty:hidden">
        {lessons.map((l) => (
          <LessonCard
            key={l.number} lesson={l} decision={decided[l.number] ?? null} onChanged={look}
            onDeciding={(on) => { if (on) kept.current.add(l.number); else kept.current.delete(l.number); }}
            onDecided={(d) => setDecided((all) => ({ ...all, [l.number]: d }))}
          />
        ))}
      </ul>
      {error ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px]">
          <p role="alert" className="m-0 text-bad">{error}</p>
          <button type="button" onClick={() => void look()} className={QUIET}>Look again</button>
        </div>
      ) : null}
    </Panel>
  );
}

function LessonCard({ lesson, decision, onDeciding, onDecided, onChanged }: {
  lesson: LessonView;
  decision: "approve" | "reject" | null;
  onDeciding: (on: boolean) => void;
  onDecided: (decision: "approve" | "reject") => void;
  onChanged: () => Promise<void>;
}) {
  const [step, setStep] = useState<"look" | "confirm" | "approve" | "reject">("look");
  const [error, setError] = useState<string | null>(null);
  const { source } = lesson;
  const busy = step === "approve" || step === "reject";

  async function decide(what: "approve" | "reject") {
    setStep(what);
    setError(null);
    onDeciding(true);
    try {
      const result = await callFunction<LessonResult>("lessons", { number: lesson.number, sha: lesson.headSha, decision: what });
      if (result.state === "done") return onDecided(what);
      setError(result.error);
      // It may have been edited since: show what it says now.
      onDeciding(false);
      await onChanged();
    } catch (e) {
      setError(wordsOf(e));
      onDeciding(false);
    } finally {
      setStep("look");
    }
  }

  return (
    <li id={`at-lesson-${lesson.number}`} className="flex flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3 text-[13px] [overflow-wrap:anywhere]">
      <p className="m-0 font-semibold">{lesson.title}</p>
      <dl className="m-0 flex flex-col gap-1.5">
        {lesson.parts.filter((p) => p.label !== "Source").map((p, i) => (
          <div key={i}>
            <dt className="text-[12px] text-faint">{p.label}</dt>
            <dd className="m-0 whitespace-pre-line text-muted">{p.text}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-faint">
        {source?.project || source?.title ? (
          <span>
            From {source.approval_id && source.title ? <Link href={`/tasks/${source.approval_id}`}>{source.title}</Link> : null}
            {source.title && source.project ? ", " : null}{source.project}
          </span>
        ) : null}
        <a href={`${lesson.url}/files`} target="_blank" rel="noreferrer">Open on GitHub to edit it</a>
      </p>

      <div role="status" className="empty:hidden">
        {decision === "approve" ? <span className="font-semibold text-good">Approved. Agents that start from now on follow it.</span> : null}
        {decision === "reject" ? <span className="font-semibold">Rejected. No agent will follow it.</span> : null}
        {!decision && lesson.blocked ? <span className="text-bad">It cannot be approved from here. {lesson.blocked}</span> : null}
      </div>
      {error && !decision ? <p role="alert" className="m-0 text-bad">{error}</p> : null}

      {decision ? null : step === "confirm" || step === "approve" ? (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0">Approve this lesson for all your agents?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => decide("approve")} className={SOLID}>
              {step === "approve" ? "Approving…" : "Yes, approve it"}
            </button>
            <button type="button" disabled={busy} onClick={() => setStep("look")} className={QUIET}>Not yet</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {lesson.blocked ? null : (
            <button type="button" disabled={busy} onClick={() => { setError(null); setStep("confirm"); }} className={SOLID}>Approve</button>
          )}
          <button type="button" disabled={busy} onClick={() => decide("reject")} className={QUIET}>
            {step === "reject" ? "Rejecting…" : "Reject"}
          </button>
        </div>
      )}
    </li>
  );
}
