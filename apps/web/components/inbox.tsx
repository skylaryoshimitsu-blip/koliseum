"use client";

/**
 * Prospects to answer on LinkedIn. The owner pastes what someone wrote, picks one
 * of two answers, sends it by hand on LinkedIn, and taps Sent to log it on the
 * lead in Zenyra Pipeline. Nothing is sent from here.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Panel, QUIET, SOLID, sinceWords } from "./bits.tsx";
import {
  draftAnswers, findProspects, listProspects, logSent, openProspect, wordsOf,
  type Draft, type Message, type Prospect,
} from "@/lib/pipeline.ts";

const FIELD = "w-full rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[14px] leading-[1.5] text-ink";

const STAGE: Record<string, string> = {
  audit_offered: "Audit offered", audit_done: "Audit done", demo_booked: "Demo booked",
  demo_done: "Demo done", not_interested: "Not interested",
};
const stageWords = (s: string) => STAGE[s] ?? s.charAt(0).toUpperCase() + s.slice(1);
/** A plain date from Pipeline, with no time zone to shift it. */
const dayWords = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function Inbox() {
  const person = useSearchParams().get("person");
  return (
    <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header>
        <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Inbox</h1>
        <p className="mt-1 mb-0 text-[13px] text-muted">
          Someone wrote back on LinkedIn? Open them here, paste what they wrote, and get two answers to choose from.
        </p>
      </header>
      {person ? <Answer key={person} id={person} /> : <People />}
    </div>
  );
}

function People() {
  const [lists, setLists] = useState<{ waiting: Prospect[]; recent: Prospect[] } | null>(null);
  const [found, setFound] = useState<{ q: string; people: Prospect[] } | null>(null);
  const [q, setQ] = useState("");
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(async () => {
    try {
      setLists(await listProspects());
      setError(null);
    } catch (e) {
      setError(wordsOf(e));
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(look, 0);
    return () => clearTimeout(timer);
  }, [look]);

  async function find(event: React.FormEvent) {
    event.preventDefault();
    const name = q.trim();
    if (name.length < 2) return setFound(null);
    setLooking(true);
    try {
      setFound({ q: name, people: (await findProspects(name)).found });
      setError(null);
    } catch (e) {
      setError(wordsOf(e));
    } finally {
      setLooking(false);
    }
  }

  return (
    <>
      <form onSubmit={find} role="search" className="flex gap-2">
        <input
          type="search" value={q} aria-label="Prospect's name" placeholder="Find a prospect by name"
          onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }}
          className={`${FIELD} min-w-0 flex-1`}
        />
        <button type="submit" disabled={looking} className={SOLID}>{looking ? "Finding…" : "Find"}</button>
      </form>
      {error ? (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <p role="alert" className="m-0 text-bad">{error}</p>
          <button type="button" onClick={() => void look()} className={QUIET}>Look again</button>
        </div>
      ) : null}

      {found ? (
        <Panel title={`Found for “${found.q}”`}>
          <Rows people={found.people} none="No prospect in Zenyra Pipeline has that name." />
        </Panel>
      ) : null}
      {lists ? (
        <>
          <Panel title="Waiting for your answer">
            <Rows people={lists.waiting} none="Nobody that Pipeline knows of. When someone writes back, open them below or find them by name." />
          </Panel>
          <Panel title="Messaged lately">
            <Rows people={lists.recent} none="No LinkedIn messages logged yet." />
          </Panel>
        </>
      ) : error ? null : <p role="status" className="m-0 text-[13px] text-muted">Looking in Zenyra Pipeline…</p>}
    </>
  );
}

function Rows({ people, none }: { people: Prospect[]; none: string }) {
  const now = new Date();
  if (people.length === 0) return <p className="m-0 text-[13px] text-muted">{none}</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {people.map((p) => (
        <li key={p.id} className="border-b border-line last:border-b-0">
          <Link
            href={`/inbox?person=${p.id}`}
            className="flex items-baseline justify-between gap-3 py-2.5 text-[13px] text-ink no-underline [overflow-wrap:anywhere]"
          >
            <span className="min-w-0">
              <span className="block font-semibold">{p.name}</span>
              <span className="block text-[12px] text-muted">{[p.title, p.agency].filter(Boolean).join(" · ")}</span>
            </span>
            <span className={`flex-none text-right text-[12px] ${p.waiting ? "text-warn" : "text-faint"}`}>
              {p.waiting ? `Wrote ${sinceWords(p.replied_at, now)}`
                : p.messaged_at ? `You wrote ${sinceWords(p.messaged_at, now)}` : "Not messaged yet"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Answer({ id }: { id: string }) {
  const [open, setOpen] = useState<{ person: Prospect; messages: Message[] } | null>(null);
  const [theirs, setTheirs] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState<"writing" | number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [done, setDone] = useState<{ next: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(async () => {
    try {
      const found = await openProspect(id);
      setOpen(found);
      setError(null);
      const last = found.messages.at(-1);
      // Already logged and not answered yet: no need to paste it again.
      if (found.person.waiting && last?.from === "them") setTheirs((t) => t || last.text);
    } catch (e) {
      setError(wordsOf(e));
    }
  }, [id]);
  useEffect(() => {
    const timer = setTimeout(look, 0);
    return () => clearTimeout(timer);
  }, [look]);

  async function write() {
    setBusy("writing");
    setError(null);
    setCopied(null);
    try {
      setDrafts((await draftAnswers(id, theirs)).drafts);
    } catch (e) {
      setError(wordsOf(e));
      // Something to write in all the same.
      setDrafts((d) => d.length ? d : [{ text: "", words: 0, problems: [] }]);
    } finally {
      setBusy(null);
    }
  }

  async function copy(i: number) {
    try {
      await navigator.clipboard.writeText(drafts[i]!.text);
      setCopied(i);
      setError(null);
    } catch {
      setError("It could not be copied. Select the words and copy them.");
    }
  }

  async function sent(i: number) {
    setBusy(i);
    setError(null);
    try {
      setDone({ next: (await logSent(id, theirs, drafts[i]!.text)).next_followup });
    } catch (e) {
      setError(wordsOf(e));
    } finally {
      setBusy(null);
    }
  }

  const back = <Link href="/inbox" className="text-[13px]">← All prospects</Link>;
  if (!open) {
    return (
      <>
        {back}
        {error ? (
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            <p role="alert" className="m-0 text-bad">{error}</p>
            <button type="button" onClick={() => void look()} className={QUIET}>Look again</button>
          </div>
        ) : <p role="status" className="m-0 text-[13px] text-muted">Looking in Zenyra Pipeline…</p>}
      </>
    );
  }

  const { person: p, messages } = open;
  const now = new Date();
  return (
    <>
      {back}
      <Panel
        title={p.name}
        action={p.linkedin ? <a href={p.linkedin} target="_blank" rel="noreferrer" className="text-[13px]">Open LinkedIn</a> : null}
      >
        <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]">
          {[p.title, p.agency, stageWords(p.stage)].filter(Boolean).join(" · ")}
        </p>
        {messages.length > 0 ? (
          <details className="mt-3 text-[13px]">
            <summary className="cursor-pointer text-muted">Earlier messages ({messages.length})</summary>
            <ol className="mt-2 mb-0 flex list-none flex-col gap-2.5 p-0">
              {messages.map((m) => (
                <li key={m.id} className="[overflow-wrap:anywhere]">
                  <span className="block text-[12px] text-faint">{m.from === "you" ? "You" : p.name} · {sinceWords(m.at, now)}</span>
                  <span className="whitespace-pre-line text-muted">{m.text || "No words were saved."}</span>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
      </Panel>

      {done ? (
        <Panel title="Logged">
          <div role="status" className="flex flex-col items-start gap-3 text-[13px]">
            <p className="m-0 font-semibold text-good">Your answer to {p.name} is saved in Zenyra Pipeline.</p>
            {done.next ? <p className="m-0 text-muted">Pipeline will remind you to follow up on {dayWords(done.next)} if they stay quiet.</p> : null}
            <Link href="/inbox" className={`${SOLID} no-underline`}>Back to the inbox</Link>
          </div>
        </Panel>
      ) : (
        <>
          <Panel title="What they wrote">
            <div className="flex flex-col items-start gap-3">
              <textarea
                rows={4} value={theirs} maxLength={4000} aria-label="What they wrote" placeholder="Paste their LinkedIn message here"
                onChange={(e) => setTheirs(e.target.value)} disabled={busy !== null} className={FIELD}
              />
              <button type="button" onClick={write} disabled={busy !== null || !theirs.trim()} className={drafts.length ? QUIET : SOLID}>
                {busy === "writing" ? "Writing, about 20 seconds…" : drafts.length ? "Write two new answers" : "Write two answers"}
              </button>
            </div>
          </Panel>
          {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
          {drafts.length > 0 ? (
            <p className="m-0 text-[13px] text-muted">
              Change the words if you like. Copy one, send it on LinkedIn, then tap Sent here so Pipeline knows.
            </p>
          ) : null}
          {drafts.map((d, i) => (
            <Panel key={i} title={drafts.length > 1 ? `Answer ${i + 1}` : "Your answer"}>
              <div className="flex flex-col items-start gap-3">
                <textarea
                  rows={6} value={d.text} maxLength={4000} aria-label={`Answer ${i + 1}`} disabled={busy !== null} className={FIELD}
                  onChange={(e) => {
                    setCopied(null);
                    setDrafts((all) => all.map((x, n) => n === i ? { ...x, text: e.target.value, problems: [] } : x));
                  }}
                />
                {d.problems.length > 0 ? <p className="m-0 text-[12px] text-warn">Check this one: {d.problems.join(" ")}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => copy(i)} disabled={busy !== null || !d.text.trim()} className={copied === i ? QUIET : SOLID}>
                    {copied === i ? "Copied" : "Copy"}
                  </button>
                  <button type="button" onClick={() => sent(i)} disabled={busy !== null || !d.text.trim()} className={copied === i ? SOLID : QUIET}>
                    {busy === i ? "Logging…" : "Sent"}
                  </button>
                </div>
              </div>
            </Panel>
          ))}
        </>
      )}
    </>
  );
}
