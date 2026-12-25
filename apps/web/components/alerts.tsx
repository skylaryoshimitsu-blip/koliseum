"use client";

/** The bell with how many alerts are new, the box under it, and the list on the Alerts page. */

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { AlertRow } from "@koliseum/core";
import { readAlerts } from "@/app/actions.ts";
import { sinceWords, stampWords } from "./bits.tsx";
import { PopMenu } from "./pop-menu.tsx";

const EVERY_MS = 60_000;

/** One count for every bell on the page. It is asked for again every minute, and when the page is looked at. */
let count = 0;
let told = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const bells = new Set<() => void>();

function tell(next: number) {
  count = next;
  told += 1;
  bells.forEach((bell) => bell());
}

async function ask() {
  if (document.hidden) return;
  const before = told;
  try {
    const answer = await fetch("/alerts/unread");
    if (!answer.ok) return;
    const { count: now } = (await answer.json()) as { count: number };
    // The list was read while this was on its way, so it is an old number.
    if (told === before) tell(now);
  } catch { /* The next one tries again. */ }
}

function watch(bell: () => void) {
  bells.add(bell);
  if (bells.size === 1) {
    void ask();
    timer = setInterval(ask, EVERY_MS);
    document.addEventListener("visibilitychange", ask);
  }
  return () => {
    bells.delete(bell);
    if (bells.size > 0) return;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", ask);
  };
}

export function Bell() {
  const unread = useSyncExternalStore(watch, () => count, () => 0);
  const [alerts, setAlerts] = useState<AlertRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    try {
      const answer = await fetch("/alerts/latest");
      if (!answer.ok) throw new Error();
      setAlerts((await answer.json()) as AlertRow[]);
    } catch {
      setFailed(true);
    }
  };
  return (
    <PopMenu
      label={unread > 0 ? `Alerts, ${unread} new` : "Alerts"} onOpen={() => void load()}
      box="w-[360px] max-w-[calc(100vw-24px)] overflow-visible border-blood!"
      className="relative flex size-[38px] flex-none items-center justify-center rounded-full border border-blood bg-card p-0 text-ink hover:bg-card-raised"
      icon={(
        <>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 8h-17C3.5 16 6 15 6 9" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
          </svg>
          {unread > 0 ? (
            <span aria-hidden="true" className="absolute -top-1 -right-1 min-w-[18px] rounded-full bg-blood px-1 text-center text-[11px] leading-[18px] font-bold text-black">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </>
      )}
    >
      {/* Points at the bell. */}
      <span aria-hidden="true" className="absolute -top-[6px] right-[calc(var(--button)-5px)] size-[10px] rotate-45 border-t border-l border-blood bg-card-raised" />
      <p className="m-0 border-b border-line px-4 py-3 text-[14px] font-semibold">Alerts</p>
      <div className="max-h-[min(420px,60vh)] overflow-y-auto overscroll-contain px-4 py-1">
        {failed ? <p role="alert" className="my-3 text-[13px] text-bad">The alerts could not be read. Close this and try again.</p>
          : alerts === null ? <p className="my-3 text-[13px] text-muted">Loading…</p>
          : <AlertList alerts={alerts} now={new Date()} />}
      </div>
      <p className="m-0 flex justify-between border-t border-line px-4 py-3 text-[13px]">
        <Link href="/alerts">See all</Link><Link href="/settings">Settings</Link>
      </p>
    </PopMenu>
  );
}

export function AlertList({ alerts, now }: { alerts: AlertRow[]; now: Date }) {
  // Seeing the list is reading it. The dots stay until it is opened again.
  useEffect(() => {
    if (alerts.some((a) => a.read_at === null)) void readAlerts().then((done) => { if (done.ok) tell(0); }, () => undefined);
  }, [alerts]);
  if (alerts.length === 0) return <p className="my-2 text-[13px] text-muted">Nothing yet. Pick what you are alerted about in <Link href="/settings">Settings</Link>.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {alerts.map((a) => (
        <li key={a.id} className="border-b border-line last:border-b-0">
          {/* Not a Link: following it marks the alert read, so it must not be fetched ahead of time. */}
          <a href={`/alerts/open?id=${a.id}`} className="-mx-2 flex items-baseline gap-3 rounded-[8px] px-2 py-3 text-[13px] text-ink hover:bg-card-raised hover:text-ink">
            <span className={`size-2 flex-none self-start rounded-full mt-1.5 ${a.read_at === null ? "bg-blood" : "bg-transparent"}`}>
              {a.read_at === null ? <span className="sr-only">New</span> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className={a.read_at === null ? "font-semibold" : ""}>{a.title}</span>
              {a.body ? <span className="block text-[12px] text-muted [overflow-wrap:anywhere]">{a.body}</span> : null}
            </span>
            <time dateTime={a.at} title={stampWords(a.at, now)} className="flex-none text-[12px] text-faint">{sinceWords(a.at, now)}</time>
          </a>
        </li>
      ))}
    </ul>
  );
}
