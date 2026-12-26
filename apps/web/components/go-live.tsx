"use client";

/** On a task's page: what going live would do, in order, one button for all of it, and how that goes. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { GoLiveRun, GoLiveSql, GoLiveView, LiveCheck, LookFor } from "@koliseum/core";
import { AskForChanges } from "./ask-for-changes.tsx";
import { FIELD, Panel, QUIET, SOLID } from "./bits.tsx";
import { Landed, type PullProps } from "./task.tsx";
import { changeGoLive, fixGoLive, requestChanges, settleLive } from "@/app/actions.ts";
import { callFunction, wordsOf } from "@/lib/call-function.ts";

const TIME_ZONE = "Asia/Manila";
const CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric" });
const dayOf = (at: Date) => at.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
const timeWords = (iso: string) => {
  const at = new Date(iso);
  return dayOf(at) === dayOf(new Date()) ? CLOCK.format(at) : `${DAY.format(at)} at ${CLOCK.format(at)}`;
};

/** "20261226_promo_themes" is Promo themes. */
const nameWords = (name: string) => {
  const words = name.replace(/^[\d_-]+/, "").replace(/[_-]+/g, " ").trim() || name;
  return words[0]!.toUpperCase() + words.slice(1);
};
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How often to look again, and how many times before the owner has to ask. */
const LOOKS = 300;
const BADGE = {
  next: "bg-card text-ink", now: "bg-card text-accent", done: "bg-card text-good", bad: "bg-card text-bad",
};

function Step({ mark, how = "next", title, children }: { mark: ReactNode; how?: keyof typeof BADGE; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 border-t border-line py-3">
      <span aria-hidden="true" className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-full border border-line text-[12px] font-semibold ${BADGE[how]}`}>{mark}</span>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="m-0 font-semibold">{title}</p>
        <div className="text-muted">{children}</div>
      </div>
    </li>
  );
}

function Sql({ file }: { file: GoLiveSql }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-0.5">
      <span title={file.name}>{file.says ? `The data: ${file.says}` : nameWords(file.name)}</span>{" · "}
      {file.applied ? <span className="text-good">Already in the database. </span> : null}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer border-0 bg-transparent p-0 text-[13px] text-accent">
        {open ? "Hide the SQL" : "Show the SQL"}
      </button>
      {file.deletes && !file.applied ? <span className="block font-semibold text-bad">This can delete data or tables.</span> : null}
      {/* Wrapped, so a phone hides none of it. Focusable, so the keyboard can scroll it. */}
      {open ? <pre tabIndex={0} className="mt-1.5 mb-1 max-h-[420px] overflow-auto whitespace-pre-wrap rounded-[8px] border border-line bg-card p-3 text-[12px] leading-[1.5] text-ink [font-variant-ligatures:none] [overflow-wrap:anywhere]"><code>{file.sql}</code></pre> : null}
    </div>
  );
}

export function GoLive({ approval, url, number, busy, finished, unsent, onceMerged }: PullProps) {
  const router = useRouter();
  const [view, setView] = useState<GoLiveView | null>(null);
  const [looks, setLooks] = useState(0);
  const [lookedAt, setLookedAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"look" | "time" | "sure" | "changes">("look");
  const [doing, setDoing] = useState<string | null>(null);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  /** The time that waits for "Are you sure?". Null is now. */
  const [at, setAt] = useState<string | null>(null);

  const look = useCallback(async () => {
    try {
      setView(await callFunction<GoLiveView>("go-live", { approval, url }));
      setError(null);
    } catch (e) {
      setError(wordsOf(e));
    }
    setLookedAt(Date.now());
    setLooks((n) => n + 1);
  }, [approval, url]);

  const pull = view?.pull ?? null, run = view?.run ?? null, plan = view?.plan ?? null;
  const every = !view || run?.state === "running" ? 4_000
    : run?.state === "scheduled" ? (Date.parse(run.run_at) - lookedAt < 60_000 ? 4_000 : 30_000)
    : run?.check?.state === "checking" ? 4_000 : run?.check?.state === "looking" ? 15_000
    : pull?.waiting || (pull?.live?.state === "building" && !run) ? 8_000 : null;
  useEffect(() => {
    if (looks > 0 && (!every || error || doing || step !== "look" || looks >= LOOKS)) return;
    const timer = setTimeout(look, looks === 0 ? 0 : every ?? 0);
    return () => clearTimeout(timer);
  }, [look, looks, every, error, doing, step]);
  // Going live finishes the task, which the rest of the page shows.
  const ended = run?.state === "live" || run?.state === "stopped";
  useEffect(() => { if (ended) router.refresh(); }, [ended, router]);

  /** Does one thing, then looks again. What went wrong stays on the page. */
  async function act(name: string, doIt: () => Promise<{ ok: boolean; error?: string } | void>) {
    setDoing(name);
    setError(null);
    let said: string | null = null;
    try {
      const result = await doIt();
      if (result && !result.ok) said = result.error ?? "That did not go through. Try again.";
    } catch (e) {
      said = wordsOf(e);
    }
    await look();
    if (said) setError(said);
    setStep("look");
    setDoing(null);
  }
  const start = (at: string | null) => act("start", async () => {
    await callFunction("go-live", {
      approval, url,
      start: { sha: pull!.headSha, files: plan!.sql.filter((f) => !f.applied).map(({ name, sha }) => ({ name, sha })), at },
    });
  });
  const change = (how: Parameters<typeof changeGoLive>[1]) => act(how, () => changeGoLive(run!.id, how));

  const onGitHub = <a href={url} target="_blank" rel="noreferrer">Open on GitHub</a>;
  const again = <button type="button" onClick={() => { setError(null); void look(); }} className={QUIET}>Look again</button>;
  const says = error ? <p role="alert" className="m-0 text-bad [overflow-wrap:anywhere]">{error}</p> : null;
  const card = (title: string, body: ReactNode) => (
    <Panel title={title}><div className="flex flex-col items-start gap-3 text-[13px]">{body}</div></Panel>
  );
  if (!pull) {
    return card("Going live", <>
      {says ?? <p role="status" className="m-0 text-muted">Looking at the work…</p>}
      {error ? again : null}
      {onGitHub}
    </>);
  }

  // Once stopped, new commits start it over: what stopped it was about the old ones.
  if (run && (run.state !== "stopped" || pull.state !== "open" || pull.headSha === run.head_sha)) {
    const site = run.live_url ? <a href={run.live_url} target="_blank" rel="noreferrer">Open the live site</a> : null;
    if (run.state === "live") {
      const changed = run.files.filter((f) => f.when !== "check").length;
      const up = changed > 0 ? `${count(changed, "database change")} applied, new code is up.` : "New code is up.";
      const links = <p className="m-0 flex flex-wrap gap-x-4">{site}{onGitHub}</p>;
      const { check } = run;
      if (!check) return card(`Live since ${timeWords(run.finished_at!)}`, <><p role="status" className="m-0 text-muted">{up}</p>{links}</>);
      const checking = check.state === "checking" || check.state === "looking";
      return card(CHECKED[check.state] ?? `Live since ${timeWords(run.finished_at!)}. Checking it now.`, <>
        <p role="status" className="m-0 text-muted">
          {up} {checking ? "You can close this page." : `Checked ${timeWords(check.finished_at!)}.`}
        </p>
        <Checked check={check} sql={run.files.some((f) => f.when === "check")} site={!!run.live_url} />
        {says}
        {check.fix_id ? <p className="m-0">An agent is fixing this. <Link href={`/tasks/${check.fix_id}`}>See it</Link></p>
          : check.state === "wrong" || check.state === "partly" ? (
          <div className="flex flex-wrap gap-2">
            {check.state === "wrong" ? (
              <button
                type="button" disabled={!!doing} className={SOLID}
                onClick={() => act("fix", async () => {
                  const result = await fixGoLive(run.id, true);
                  if (result.task) router.push(`/tasks/${result.task}`);
                  return result;
                })}
              >
                {doing === "fix" ? "Sending…" : "Send to an agent to fix"}
              </button>
            ) : null}
            <button type="button" disabled={!!doing} className={QUIET} onClick={() => act("check", () => settleLive(run.id, "check_go_live_again"))}>{doing === "check" ? "Starting…" : "Check again"}</button>
            {check.state === "wrong" ? <button type="button" disabled={!!doing} className={QUIET} onClick={() => act("fine", () => settleLive(run.id, "accept_go_live"))}>{doing === "fine" ? "Saving…" : "It\u2019s fine"}</button> : null}
          </div>
        ) : null}
        {links}
      </>);
    }
    if (run.state === "scheduled" && Date.parse(run.run_at) > lookedAt) {
      return card(`Goes live ${DAY.format(new Date(run.run_at))} at ${CLOCK.format(new Date(run.run_at))}`, <>
        <p role="status" className="m-0 text-muted">
          You don&apos;t need to be here. Only what you saw will run: if the code or the SQL changes before then, it stops and tells you.
        </p>
        {plan ? <Steps plan={plan.sql} site={plan.site} files={pull.changedFiles} link={onGitHub} /> : null}
        {says}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!!doing} onClick={() => change("go_live_now")} className={QUIET}>{doing === "go_live_now" ? "Starting…" : "Go live now"}</button>
          <button type="button" disabled={!!doing} onClick={() => change("cancel_go_live")} className={QUIET}>{doing === "cancel_go_live" ? "Cancelling…" : "Cancel"}</button>
        </div>
      </>);
    }
    const { items, now } = progress(run);
    const stopped = run.state === "stopped";
    const merged = run.step === "deploy" || run.step === "after";
    // An agent has no keys, so it cannot fix one.
    const key = /\b(SB|GITHUB)_TOKEN/.test(run.error ?? "");
    return card(stopped ? `Stopped at step ${now + 1}` : "Going live", <>
      <p role="status" className={`m-0 ${stopped ? "text-ink" : "text-muted"}`}>
        {!stopped ? "You can close this page."
          : merged ? "The new code was merged. Nothing after this step was done."
          : now > 0 ? "The site runs the version before: the new code was not merged. The database changes that ran stay."
          : "The site is unchanged: the new code was not merged."}
      </p>
      <ol className="m-0 w-full list-none p-0">
        {items.map((item, i) => {
          const how = i < now ? "done" : i > now ? "next" : stopped ? "bad" : "now";
          return (
            <Step key={i} how={how} mark={how === "done" ? "✓" : how === "bad" ? "✕" : how === "now" ? "●" : i + 1} title={item.title}>
              {how === "done" ? <span className="text-good">{item.file ? "Applied" : "Live"}</span>
                : how === "bad" ? run.error : how === "next" ? stopped ? "Not started" : "Next" : item.doing}
            </Step>
          );
        })}
      </ol>
      {says}
      {!stopped ? null : run.fix_id ? <p className="m-0">An agent is fixing this. <Link href={`/tasks/${run.fix_id}`}>See it</Link></p>
        : busy ? <p className="m-0 text-muted">An agent is still working.</p> : (
        <div className="flex flex-wrap gap-2">
          {key ? null : (
            <button
              type="button" disabled={!!doing} className={SOLID}
              onClick={() => act("fix", async () => {
                const result = await fixGoLive(run.id);
                if (result.task && result.task !== approval) router.push(`/tasks/${result.task}`); else router.refresh();
                return result;
              })}
            >
              {doing === "fix" ? "Sending…" : "Send to an agent to fix"}
            </button>
          )}
          <button type="button" disabled={!!doing} onClick={() => change("retry_go_live")} className={key ? SOLID : QUIET}>{doing === "retry_go_live" ? "Starting…" : "Try again"}</button>
        </div>
      )}
      {looks >= LOOKS && !stopped ? again : null}
    </>);
  }

  if (pull.state !== "open" || !plan) {
    return <>
      {card(`Pull request ${number}`, <>
        <p className="m-0 font-semibold [overflow-wrap:anywhere]">{pull.title}</p>
        <div role="status">{pull.state === "closed" ? "Closed without merging." : <Landed live={pull.live} waited={looks >= LOOKS} />}</div>
        {onGitHub}
      </>)}
      {pull.state === "merged" ? onceMerged : null}
    </>;
  }

  const ready = !busy && !pull.blocked && !pull.waiting && !plan.problem;
  const sql = plan.sql.filter((f) => !f.applied && f.when !== "check"), deleting = sql.some((f) => f.deletes);
  const passed = pull.checks.length > 0 ? "Checks passed." : "It has no checks.";
  const go = (at: string | null) => {
    setAt(at);
    if (deleting) setStep("sure"); else void start(at);
  };
  return card(ready ? "Ready to go live" : "Not ready to go live", <>
    <div role="status">
      <p className="m-0 text-muted">
        Nothing is live yet. {ready ? `${passed} ` : ""}
        {pull.previews.map((p, i) => (
          <a key={p} href={p} target="_blank" rel="noreferrer" className="mr-2 font-semibold">Open the preview{pull.previews.length > 1 ? ` ${i + 1}` : ""}</a>
        ))}
      </p>
      {busy ? <p className="mt-1 mb-0 text-muted">An agent is still working. You can go live when it has finished.</p>
        : pull.blocked || plan.problem ? <p className="mt-1 mb-0 text-bad [overflow-wrap:anywhere]">{pull.blocked ?? plan.problem}</p>
        : pull.waiting ? <p className="mt-1 mb-0 text-muted">{pull.waiting}</p> : null}
    </div>
    <Steps plan={plan.sql} site={plan.site} files={pull.changedFiles} link={onGitHub} />
    {plan.left.length > 0 ? <p className="m-0 text-[12px] text-muted [overflow-wrap:anywhere]">SQL files that do not run: {plan.left.join(", ")}.</p> : null}
    {says}
    {step === "changes" ? <AskForChanges approval={approval} url={url} number={number} unsent={unsent} onCancel={() => setStep("look")} /> : null}
    {step === "time" ? (
      <form onSubmit={(e) => { e.preventDefault(); go(new Date(`${day}T${time}:00+08:00`).toISOString()); }} className="flex w-full max-w-[360px] flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
        <p className="m-0 font-semibold">Pick a time</p>
        <label className="w-full text-muted">Day<input type="date" required value={day} min={dayOf(new Date())} onChange={(e) => setDay(e.target.value)} className={`${FIELD} mt-1 w-full`} /></label>
        <label className="w-full text-muted">Time, Manila<input type="time" required value={time} onChange={(e) => setTime(e.target.value)} className={`${FIELD} mt-1 w-full`} /></label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!!doing} className={SOLID}>{doing ? "Setting…" : "Set it"}</button>
          <button type="button" disabled={!!doing} onClick={() => setStep("look")} className={QUIET}>Back</button>
        </div>
      </form>
    ) : null}
    {step === "sure" ? (
      <div className="flex flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
        <p className="m-0"><strong className="text-bad">This SQL can delete data from your live database, and Koliseum cannot undo it.</strong> Are you sure?</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!!doing} onClick={() => void start(at)} className={SOLID}>{doing ? "Starting…" : at ? "Yes, set it" : "Yes, go live"}</button>
          <button type="button" disabled={!!doing} onClick={() => setStep("look")} className={QUIET}>Not yet</button>
        </div>
      </div>
    ) : null}
    {step === "look" && !busy ? (
      <div className="flex flex-wrap gap-2 empty:hidden">
        {ready ? <>
          <button type="button" disabled={!!doing} onClick={() => go(null)} className={SOLID}>{doing === "start" ? "Starting…" : "Go live"}</button>
          <button
            type="button" disabled={!!doing} className={QUIET}
            onClick={() => { setError(null); setDay(dayOf(new Date())); setTime(""); setStep("time"); }}
          >
            Pick a time
          </button>
        </> : null}
        {plan.ask && !finished ? (
          <button type="button" disabled={!!doing} className={SOLID} onClick={() => act("ask", async () => {
            const result = await requestChanges(approval, url, plan.ask!);
            router.refresh();
            return result;
          })}>{doing === "ask" ? "Sending…" : "Send to an agent to fix"}</button>
        ) : null}
        {!finished ? <button type="button" disabled={!!doing} onClick={() => { setError(null); setStep("changes"); }} className={QUIET}>Ask for changes</button> : null}
        {!ready || error ? again : null}
      </div>
    ) : null}
    {ready && sql.length > 0 && step !== "changes" ? <p className="m-0 text-[12px] text-muted">Changes your live database. Koliseum cannot undo that.</p> : null}
  </>);
}

const CHECKED: Partial<Record<LiveCheck["state"], string>> = {
  right: "Live and checked", partly: "Live, but not fully checked", wrong: "Live, but something is wrong", fine: "Live. You said it\u2019s fine.",
};

/** What was checked once it was live, and what still is. */
function Checked({ check, sql, site }: { check: LiveCheck; sql: boolean; site: boolean }) {
  const { state, results, report } = check;
  const saw = state === "right" ? "done" : state === "partly" ? "next" : "bad";
  return (
    <ol className="m-0 w-full list-none p-0">
      {results.map((r, i) => (
        <Step key={i} how={r.ok ? "done" : r.ok === null ? "next" : "bad"} mark={r.ok ? "✓" : r.ok === null ? "–" : "✕"} title={r.ok === null ? `Not checked: ${r.what}` : r.what}>{r.said}</Step>
      ))}
      {state === "checking" ? <Step how="now" mark="●" title={site ? "Opening the site" : "Checking the data"}>{site && sql ? "And checking the data" : null}</Step> : null}
      {state === "looking" ? (
        <Step how="now" mark="●" title="An agent is looking at the site">
          On a phone size and a computer size. {check.session_url ? <a href={check.session_url} target="_blank" rel="noreferrer">Open Claude Code</a> : null}
        </Step>
      ) : null}
      {report ? <Step how={saw} mark={saw === "done" ? "✓" : saw === "bad" ? "✕" : "–"} title={check.session_url ? "What the agent saw" : "Not looked at"}><span className="whitespace-pre-line">{report}</span></Step> : null}
    </ol>
  );
}

/** What going live does, in order. */
function Steps({ plan, site, files, link }: { plan: GoLiveSql[]; site: LookFor[]; files: number; link: ReactNode }) {
  const steps: { title: string; body: ReactNode }[] = [{ title: "New code", body: <>{count(files, "file")} changed. {link}</> }];
  const of = (when: GoLiveSql["when"]) => plan.filter((f) => f.when === when);
  const list = (some: GoLiveSql[]) => some.map((f) => <Sql key={f.name} file={f} />);
  if (of("before").length > 0) steps.unshift({ title: "Database, before the code", body: list(of("before")) });
  if (of("after").length > 0) steps.push({ title: "Database, once the new code is up", body: list(of("after")) });
  if (of("check").length + site.length > 0) {
    steps.push({ title: "Check that it worked", body: <>
      {list(of("check"))}
      {site.map((l, i) => <div key={i} className="mt-0.5">The site: {l.path} {l.says}</div>)}
    </> });
  }
  return (
    <ol className="m-0 w-full list-none border-b border-line p-0">
      {steps.map((s, i) => <Step key={s.title} mark={i + 1} title={s.title}>{s.body}</Step>)}
    </ol>
  );
}

/** Each SQL file and the code as its own step, and which one it is at. */
function progress(run: GoLiveRun) {
  const of = (when: "before" | "after") => run.files.filter((f) => f.when === when);
  const item = (f: { name: string }) => ({ title: nameWords(f.name), file: true, doing: "Running it on the database" });
  const code = {
    title: "New code", file: false,
    doing: run.step === "deploy" ? "Merged. Waiting for the site to be up." : run.step === "merge" ? "Merging" : "Starting",
  };
  const first = of("before"), last = of("after");
  const waiting = (files: { name: string }[]) => {
    const i = files.findIndex((f) => run.changes[f.name] !== "applied");
    return i < 0 ? files.length : i;
  };
  const now = run.step === "before" ? waiting(first) : run.step === "after" ? Math.min(first.length + 1 + waiting(last), first.length + last.length) : first.length;
  return { items: [...first.map(item), code, ...last.map(item)], now };
}
