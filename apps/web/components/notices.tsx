"use client";

/** The lists on the Reports and Log pages. */

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fromDiscord, NOTICE_KINDS, reportTitle, type NoticeRow, type ReportRow } from "@koliseum/core";
import { askForFix } from "@/app/actions.ts";
import { QUIET, stampWords } from "./bits.tsx";
import { Markdown } from "./markdown.tsx";

export function ReportList({ reports, open, now }: { reports: ReportRow[]; open: string | null; now: Date }) {
  if (reports.length === 0) return <p className="m-0 text-[13px] text-muted">No reports yet.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {reports.map((r) => (
        <li key={r.id} id={`at-${r.id}`} className="border-b border-line last:border-b-0">
          <details className="group" open={r.id === open}>
            <summary className="flex cursor-pointer list-none items-baseline gap-3 py-3 text-[13px] [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="text-accent transition-transform group-open:rotate-90">›</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{reportTitle(r)}</span>
                {r.status === "failed" ? <span className="ml-2 text-[12px] text-bad">Failed</span> : null}
                {r.kind !== "work.report" && r.summary ? <span className="block truncate text-[12px] text-muted group-open:hidden">{r.summary}</span> : null}
              </span>
              <time dateTime={r.at} className="flex-none text-[12px] text-faint">{stampWords(r.at, now)}</time>
            </summary>
            <div className="pb-4 pl-5 text-[13px]">
              <Markdown text={fromDiscord(r.body)} />
              {r.has_pdf ? <a href={`/reports/${r.id}/pdf`} download className={`${QUIET} mt-3 inline-block`}>Download PDF</a> : null}
              {r.fix_task ? <Fix report={r} /> : null}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** Start fix, or how far the fix is. */
function Fix({ report: { fix_task, fix_status, fix_approval, fix_decision } }: { report: ReportRow }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const said = "mt-3 mb-0 text-[12px] text-muted";
  if (fix_decision === "pending") return <p className={said}>The fix is <Link href="/">waiting for your approval on Home</Link>.</p>;
  if (fix_decision === "approved") return <p className={said}>You approved the fix. <Link href={`/tasks/${fix_approval}`}>See the task</Link></p>;
  if (fix_decision === "rejected") return <p className={said}>You rejected the fix.</p>;
  if (fix_status !== "open") return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button
        type="button" disabled={busy} className={QUIET}
        onClick={() => start(async () => {
          const res = await askForFix(fix_task!).catch(() => ({ ok: false, error: undefined }));
          setError(res.ok ? null : res.error ?? "That did not work. Try again.");
          router.refresh();
        })}
      >
        {busy ? "Asking…" : "Start fix"}
      </button>
      <span className="text-[12px] text-muted">Asks for your approval on Home first.</span>
      {error ? <span role="alert" className="text-[12px] text-bad">{error}</span> : null}
    </div>
  );
}

const KIND_LABEL = Object.fromEntries(NOTICE_KINDS.map((k) => [k.kind, k.label]));

export function NoticeList({ notices, now }: { notices: (NoticeRow & { project: string | null })[]; now: Date }) {
  if (notices.length === 0) return <p className="m-0 text-[13px] text-muted">Nothing here yet. Messages show up as sessions post them.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {notices.map((n) => (
        <li key={n.id} id={`at-${n.id}`} className="border-b border-line py-3 last:border-b-0">
          <p className="mt-0 mb-1 flex flex-wrap gap-x-2 text-[12px] text-faint">
            <time dateTime={n.at}>{stampWords(n.at, now)}</time>
            {n.project ? <span>· {n.project}</span> : null}
            {n.kind !== "log" ? <span>· {KIND_LABEL[n.kind]}</span> : null}
          </p>
          <div className="text-[13px]"><Markdown text={fromDiscord(n.body)} /></div>
        </li>
      ))}
    </ul>
  );
}
