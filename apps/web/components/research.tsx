"use client";

/**
 * Deep research in a chat: the card that starts it, how it is going, and its
 * report. What the card shows is all that is sent.
 */

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { reportParts, type ChatCardRow, type ChatModelRow, type ModelProviderRow, type ResearchRow } from "@koliseum/core";
import { startResearch, stopResearch, dismissChatAction, type ActionResult } from "@/app/actions.ts";
import { FIELD, QUIET, SOLID } from "./bits.tsx";
import { modelLabel } from "./chat-words.ts";
import { Markdown } from "./markdown.tsx";
import { useRefresh } from "./refresh.tsx";

const LIMITS = [1, 2, 3, 5, 10];
const USUAL_LIMIT = 3;
const USUAL_MODEL = "claude-opus-5-6";
const RECHECK_MS = 10_000;
const BOX = "rounded-[10px] border border-line-strong bg-card p-3.5";

const usd = (n: number) => `$${Number(n).toFixed(2)}`;
const minutes = (from: string, to: number) => Math.max(1, Math.round((to - Date.parse(from)) / 60_000));

/** Looks again while any is going. */
export function useResearchRecheck(research: ResearchRow[]) {
  const refresh = useRefresh();
  const going = research.some((r) => !r.ended_at);
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [going, refresh]);
}

function useRun() {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<ActionResult>) => {
    setError(null);
    start(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.slow ? "No answer came, so it may have gone through. Look again before you retry."
          : result.error ?? "That did not go through. Try again.");
      }
      refresh();
    });
  };
  return { busy, run, note: error ? <p role="alert" className="mt-2 mb-0 text-[12px] text-bad">{error}</p> : null };
}

export interface ResearchChoices {
  models: ChatModelRow[];
  providers: ModelProviderRow[];
  spentUsd: number;
  capUsd: number;
}

export function ResearchCard({ card, job, choices }: { card: ChatCardRow; job: ResearchRow | undefined; choices: ResearchChoices }) {
  if (job) return <Progress job={job} />;
  if (card.state === "suggested") return <Offer card={card} choices={choices} />;
  return (
    <section aria-label="Deep research" className={`mt-3 ${BOX}`}>
      <p className="m-0 text-[14px] font-semibold">Deep research: {card.title}</p>
      <p className="mt-1.5 mb-0 text-[12px] text-faint">{card.state === "dismissed" ? "Dismissed. Nothing was sent." : "Started."}</p>
    </section>
  );
}

function Offer({ card, choices: { models, providers, spentUsd, capUsd } }: { card: ChatCardRow; choices: ResearchChoices }) {
  const { busy, run, note } = useRun();
  const able = models.filter((m) => m.enabled && providers.find((p) => p.id === m.provider_id)?.protocol === "anthropic");
  const left = Math.max(0, capUsd - spentUsd);
  const [model, setModel] = useState(able.find((m) => m.id === USUAL_MODEL)?.id ?? able[0]?.id ?? "");
  const [limit, setLimit] = useState(left >= USUAL_LIMIT ? USUAL_LIMIT : LIMITS.filter((l) => l <= left).at(-1) ?? 1);
  const [brief, setBrief] = useState(card.detail ?? "");
  const [editing, setEditing] = useState(false);
  const row = "flex min-h-[44px] items-center justify-between gap-3 border-t border-line text-[13px]";
  const pick = "max-w-[65%] rounded-[8px] border border-line bg-field px-2 py-1.5 text-[13px] text-ink";
  return (
    <section aria-label="Deep research" className={`mt-3 ${BOX}`}>
      <p className="m-0 text-[14px] font-semibold [overflow-wrap:anywhere]">Deep research: {card.title}</p>
      <p className="mt-1 mb-2 text-[12px] text-muted">This is everything the researcher will see:</p>
      {editing ? (
        <textarea
          aria-label="Brief" value={brief} maxLength={4000} rows={8} onChange={(e) => setBrief(e.target.value)}
          className={`${FIELD} w-full resize-y`}
        />
      ) : <p className="m-0 text-[13px] whitespace-pre-line [overflow-wrap:anywhere]">{brief}</p>}
      <div className="mt-3">
        <label className={row}>
          <span className="text-muted">Model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)} className={pick}>
            {able.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <label className={row}>
          <span className="text-muted">Spend up to</span>
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className={pick}>
            {LIMITS.map((l) => <option key={l} value={l} disabled={l > left}>{usd(l)}</option>)}
          </select>
        </label>
        <p className={`${row} m-0`}><span className="text-muted">Left this month</span><span>{usd(left)} of ${capUsd}</span></p>
      </div>
      {left < 1 ? <p className="mt-1 mb-0 text-[12px] text-warn">Too little is left of this month&rsquo;s chat limit to start one.</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy || left < 1 || !brief.trim() || !model} onClick={() => run(() => startResearch(card.id, brief, model, limit))} className={SOLID}>
          {busy ? "Working…" : "Start research"}
        </button>
        <button type="button" disabled={busy} onClick={() => setEditing(!editing)} className={QUIET}>{editing ? "Done editing" : "Edit"}</button>
        <button type="button" disabled={busy} onClick={() => run(() => dismissChatAction(card.id))} className={QUIET}>Dismiss</button>
      </div>
      {note}
    </section>
  );
}

function Progress({ job }: { job: ResearchRow }) {
  const { busy, run, note } = useRun();
  // Told on the page alone: the server's minute and the browser's could differ.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, []);
  if (job.ended_at) {
    return (
      <section aria-label="Deep research" className={`mt-3 ${BOX}`}>
        <p className="m-0 text-[14px] font-semibold [overflow-wrap:anywhere]">Deep research: {job.title}</p>
        {job.state === "done" ? (
          <p className="mt-1.5 mb-0 text-[12px] text-good">
            Done. {job.message_id ? <Link href={`/research/${job.id}`}>Open the report</Link> : null}
          </p>
        ) : <p className="mt-1.5 mb-0 text-[12px] text-bad [overflow-wrap:anywhere]">{job.error} {Number(job.cost_usd) > 0 ? `It cost ${usd(job.cost_usd)}.` : null}</p>}
      </section>
    );
  }
  const used = Math.min(100, (Number(job.cost_usd) / Number(job.limit_usd)) * 100);
  const wrapping = job.state === "writing" || job.stop_asked;
  return (
    <section aria-label="Deep research" className={`mt-3 ${BOX}`}>
      <p role="status" className="m-0 text-[14px] font-semibold">
        {wrapping ? "Writing the report" : "Researching"}{now ? ` · ${minutes(job.created_at, now)} min` : ""}
      </p>
      <p className="mt-1 mb-0 text-[13px] text-muted [overflow-wrap:anywhere]">{job.title}</p>
      <p className="mt-1 mb-0 text-[12px] text-muted">You can close this. An alert comes when it&rsquo;s done.</p>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-card-raised" aria-hidden="true">
        <div className="h-full rounded-full bg-accent" style={{ width: `${used}%` }} />
      </div>
      <p className="mt-1.5 mb-0 text-[12px] text-muted">{usd(job.cost_usd)} of {usd(job.limit_usd)} used</p>
      {job.lately.length > 0 ? (
        <>
          <p className="mt-3 mb-1 text-[13px] font-semibold">Lately</p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[12px] text-muted">
            {job.lately.map((step, i) => (
              <li key={`${i}-${step.text}`} className="[overflow-wrap:anywhere]">{step.kind === "search" ? "Searched" : "Read"}: {step.kind === "page" ? short(step.text) : step.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {wrapping ? null : (
        <button type="button" disabled={busy} onClick={() => run(() => stopResearch(job.id))} className={`mt-3 ${QUIET}`}>
          {busy ? "Working…" : "Stop and keep what it has"}
        </button>
      )}
      {note}
    </section>
  );
}

/** An address without what nobody reads. */
const short = (url: string) => {
  const plain = url.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
  return plain.length > 80 ? `${plain.slice(0, 79)}…` : plain;
};

const EARLY = {
  stopped: "You stopped it early, so it covers what it had read by then.",
  limit: "It reached its spending limit, so it covers what it had read by then.",
  time: "It was asked to finish before it had read everything it wanted to.",
};

export function ReportFacts({ job, models }: { job: ResearchRow; models?: ChatModelRow[] }) {
  return (
    <>
      <p className="mt-1 mb-0 text-[12px] text-muted">
        {minutes(job.created_at, Date.parse(job.ended_at!))} min · {job.pages} page{job.pages === 1 ? "" : "s"} read · {usd(job.cost_usd)}
        {models ? ` · ${modelLabel(models, job.model)}` : ""}
      </p>
      {job.cut_short ? <p className="mt-1 mb-0 text-[12px] text-warn">{EARLY[job.cut_short]}</p> : null}
    </>
  );
}

/** The report as it lands in the chat: the short of it, with the rest a tap away. */
export function ResearchReport({ job, text, models }: { job: ResearchRow; text: string; models: ChatModelRow[] }) {
  const { title, short: body, sources, sourceCount } = reportParts(text);
  return (
    <section aria-label="Research report" className={BOX}>
      <p className="m-0 text-[15px] font-semibold [overflow-wrap:anywhere]">{title ?? job.title}</p>
      <ReportFacts job={job} models={models} />
      <div className="mt-3 text-[14px]"><Markdown text={body} /></div>
      {sources ? (
        <details className="mt-3 text-[13px]">
          <summary className="cursor-pointer text-accent">{sourceCount > 0 ? `${sourceCount} source${sourceCount === 1 ? "" : "s"}` : "Sources"}</summary>
          <div className="mt-2"><Markdown text={sources} /></div>
        </details>
      ) : null}
      <div className="mt-3.5 flex flex-wrap gap-2">
        <Link href={`/research/${job.id}`} className={`${SOLID} no-underline`}>Open full report</Link>
        <Link href={`/research/${job.id}?print`} className={`${QUIET} no-underline`}>Save as PDF</Link>
      </div>
    </section>
  );
}

/** Opens the print window, where the report is saved as a PDF. */
export function PrintReport({ now }: { now: boolean }) {
  useEffect(() => {
    if (!now) return;
    // Once drawn. The address loses its ?print, so a reload doesn't open it again.
    const timer = setTimeout(() => {
      window.history.replaceState(null, "", window.location.pathname);
      window.print();
    }, 300);
    return () => clearTimeout(timer);
  }, [now]);
  return <button type="button" onClick={() => window.print()} className={`${QUIET} print:hidden`}>Save as PDF</button>;
}
