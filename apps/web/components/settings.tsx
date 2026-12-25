"use client";

/** The Settings page: chat, the name on Home, the connections and the authenticator. */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { connectionFlags, NOTICE_KINDS, type Connection, type NoticeKind } from "@koliseum/core";
import type { SettingsData } from "@/lib/shapes.ts";
import { saveSettings, showChatModel, switchDiscord, type ActionResult } from "@/app/actions.ts";
import { MfaFlow } from "@/app/mfa/mfa-flow.tsx";
import { createClient } from "@/lib/supabase/client.ts";
import { removeOldAuthenticators } from "@/lib/supabase/authenticators.ts";
import { SettingsTabs } from "./settings-tabs.tsx";
import { FIELD, Panel, PROVIDER_LABEL, QUIET, sinceWords, SOLID } from "./bits.tsx";

export function Settings({ data, connections, authenticators, now }: {
  data: SettingsData; connections: Connection[]; authenticators: number; now: string;
}) {
  return (
    <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <SettingsTabs page="/settings" />
      <Panel title="Chat">{data.chat ? <Chat chat={data.chat} /> : <Unread />}</Panel>
      <Panel title="Your name">{data.name === null ? <Unread /> : <Name name={data.name} />}</Panel>
      <Panel title="Discord">{data.discordOff === null ? <Unread /> : <Discord off={data.discordOff} />}</Panel>
      <Connections connections={connections} at={new Date(now)} />
      <Authenticator count={authenticators} />
    </div>
  );
}

const Unread = () => <p className="m-0 text-[13px] text-muted">Could not read this. Reload the page to try again.</p>;

/** Runs a change, then shows the page as it is now. */
function useChange() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [said, setSaid] = useState<ActionResult | null>(null);
  const change = (doIt: () => Promise<ActionResult>) => {
    setSaid(null);
    start(async () => {
      setSaid(await doIt().catch(() => ({ ok: false })));
      router.refresh();
    });
  };
  const words = said === null || busy ? null : said.ok
    ? <span role="status" className="text-[13px] text-good">Saved</span>
    : <span role="alert" className="text-[13px] text-bad">{said.error ?? "That could not be saved. Try again."}</span>;
  return { busy, change, words, clear: () => setSaid(null) };
}

function Chat({ chat }: { chat: NonNullable<SettingsData["chat"]> }) {
  const [cap, setCap] = useState(String(chat.capUsd));
  const [choice, setModel] = useState(chat.defaultModel);
  // The choice may have been switched off below before it was saved.
  const model = chat.models.some((m) => m.enabled && m.id === choice) ? choice : chat.defaultModel;
  const saving = useChange();
  const showing = useChange();
  const groups = chat.providers.map((p) => ({ ...p, models: chat.models.filter((m) => m.provider_id === p.id) }));

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => { e.preventDefault(); saving.change(() => saveSettings({ cap: Number(cap), model })); }}
      >
        <label className="flex flex-col gap-1.5 text-[13px]">
          Monthly limit, in dollars
          <input
            type="number" inputMode="numeric" min={1} max={500} step={1} required value={cap}
            onChange={(e) => { setCap(e.target.value); saving.clear(); }} className={`${FIELD} w-32`}
          />
          <span className="text-[12px] text-muted">
            ${chat.spentUsd.toFixed(2)} used this month. Chat stops at the limit. Claude Code sessions don&rsquo;t count.
          </span>
        </label>
        <label className="flex flex-col gap-1.5 text-[13px]">
          Default model
          <select value={model} onChange={(e) => { setModel(e.target.value); saving.clear(); }} className={`${FIELD} max-w-full self-start`}>
            {groups.map((p) => (
              <optgroup key={p.id} label={p.label}>
                {p.models.filter((m) => m.enabled).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </optgroup>
            ))}
          </select>
          <span className="text-[12px] text-muted">New chats start with this one.</span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={saving.busy} className={SOLID}>{saving.busy ? "Saving…" : "Save"}</button>
          {saving.words}
        </div>
      </form>

      <fieldset disabled={showing.busy} className="m-0 min-w-0 border-0 border-t border-line p-0 pt-4">
        <legend className="sr-only">Models shown in Chat</legend>
        <div className="mb-1 flex flex-wrap items-center gap-3">
          <h3 className="m-0 text-[13px] font-semibold">Models shown in Chat</h3>
          {showing.words}
        </div>
        {groups.map((p) => (
          <div key={p.id}>
            <p className="mt-2 mb-0 text-[11px] uppercase tracking-[0.06em] text-faint">{p.label}</p>
            {p.models.map((m) => (
              <label key={m.id} className="flex items-center gap-2.5 py-2 text-[13px]">
                <input
                  type="checkbox" checked={m.enabled} disabled={m.id === chat.defaultModel} className="size-4 flex-none accent-accent"
                  onChange={(e) => { const on = e.target.checked; showing.change(() => showChatModel(m.id, on)); }}
                />
                {m.label}
                {m.id === chat.defaultModel ? <span className="text-[12px] text-faint">Default, always shown</span> : null}
              </label>
            ))}
          </div>
        ))}
      </fieldset>
    </div>
  );
}

function Name({ name: saved }: { name: string }) {
  const [name, setName] = useState(saved);
  const { busy, change, words, clear } = useChange();
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); change(() => saveSettings({ name })); }}>
      <label className="flex flex-col gap-1.5 text-[13px]">
        Name in the greeting on Home
        <input maxLength={40} value={name} onChange={(e) => { setName(e.target.value); clear(); }} className={`${FIELD} w-full max-w-[320px]`} />
        <span className="text-[12px] text-muted">Leave it empty for a greeting without a name.</span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={SOLID}>{busy ? "Saving…" : "Save"}</button>
        {words}
      </div>
    </form>
  );
}

function Discord({ off }: { off: NoticeKind[] }) {
  const { busy, change, words } = useChange();
  return (
    <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">Sent to Discord</legend>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <p className="m-0 text-[13px] text-muted">
          What gets sent to Discord. All of it stays in Koliseum either way.
        </p>
        {words}
      </div>
      {NOTICE_KINDS.map(({ kind, label, about }) => (
        <label key={kind} className="flex items-start gap-3 border-t border-line py-2.5 text-[13px] first-of-type:border-t-0">
          <input
            type="checkbox" role="switch" aria-label={label} checked={!off.includes(kind)}
            onChange={(e) => { const send = e.target.checked; change(() => switchDiscord(kind, send)); }} className="switch mt-0.5"
          />
          <span className="min-w-0">
            {label}
            <span className="block text-[12px] text-muted">{about}</span>
          </span>
        </label>
      ))}
      <p className="mt-1 mb-0 text-[12px] text-faint">Messages to a client&rsquo;s team channel are not affected.</p>
    </fieldset>
  );
}

const STATUS: Record<Connection["status"], string> = {
  ok: "Works", pending: "Not checked yet", failing: "Not working", expired: "Token expired",
};

function Connections({ connections, at }: { connections: Connection[]; at: Date }) {
  const flags = connectionFlags(connections, at);
  return (
    <Panel title="Connections" tone={flags.some((f) => !f.healthy || f.expiringSoon) ? "warn" : "plain"}>
      <p className="m-0 text-[12px] text-muted">What Koliseum reads your projects with. The engine checks each one every few minutes.</p>
      {flags.length === 0 ? <div className="mt-2"><Unread /></div> : null}
      <ul className="m-0 flex list-none flex-col p-0">
        {flags.map(({ connection: c, healthy, expiringSoon, daysUntilExpiry }) => (
          <li key={c.id} className="border-b border-line py-2.5 text-[13px] last:border-b-0 last:pb-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{c.label}</span>
              <span className={`text-[12px] ${healthy ? "text-good" : "text-warn"}`}>{STATUS[c.status]}</span>
              <span className="ml-auto text-[12px] text-faint">{c.lastOkAt ? `last worked ${sinceWords(c.lastOkAt, at)}` : "has not worked yet"}</span>
            </div>
            {c.status === "failing" || c.status === "expired" || expiringSoon ? (
              <p className="mt-1 mb-0 text-[12px] text-muted [overflow-wrap:anywhere]">
                {healthy ? `Its token ${daysUntilExpiry! < 0 ? "should have expired" : daysUntilExpiry === 0 ? "expires today" : `expires in ${daysUntilExpiry} day${daysUntilExpiry === 1 ? "" : "s"}`}. ` : ""}
                Make a new token in {PROVIDER_LABEL[c.provider]}, then save it in Supabase under Edge Functions, Secrets, as {c.secretName}.
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Authenticator({ count }: { count: number }) {
  const router = useRouter();
  const [step, setStep] = useState<"look" | "replace" | "done">("look");
  const [oldGone, setOldGone] = useState(true);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const oldLeft = count > 1 || !oldGone;
  if (step === "replace") {
    return (
      <Panel title="Replace authenticator">
        <p className="mt-0 mb-4 text-[13px] text-muted">Your old code keeps working until the new one has been confirmed. After that, your other devices ask you to sign in again.</p>
        <div className="max-w-[420px]">
          <MfaFlow mode="replace" onReplaced={(gone) => { setOldGone(gone); setStep("done"); router.refresh(); }} />
          <button type="button" onClick={() => setStep("look")} className={`${QUIET} mt-3`}>Cancel</button>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="Authenticator" tone={oldLeft ? "warn" : "plain"}>
      {step === "done" ? (
        <p role="status" className="mt-0 mb-3 text-[13px] text-good">
          The new authenticator works. Use its codes from now on, on every device.
        </p>
      ) : null}
      {oldLeft ? (
        <>
          <p className="mt-0 mb-3 text-[13px] text-muted">Your old authenticator still works too. Remove it to finish.</p>
          <button
            type="button" disabled={busy} className={SOLID}
            onClick={() => {
              setError(null);
              start(async () => {
                const gone = await removeOldAuthenticators(createClient());
                setOldGone(gone);
                if (!gone) setError("It could not be removed. Try again.");
                router.refresh();
              });
            }}
          >
            {busy ? "Removing…" : "Remove the old one"}
          </button>
        </>
      ) : step === "done" ? (
        <p className="m-0 text-[13px] text-muted">The old one is gone from Koliseum. You can delete its entry in your app: keep the one that gave the code you just typed.</p>
      ) : (
        <>
          <p className="mt-0 mb-3 text-[13px] text-muted">
            The six-digit code you sign in with. Replace it for a new phone, or if its QR code or setup key was ever shared.
          </p>
          <button type="button" onClick={() => setStep("replace")} className={QUIET}>Replace authenticator</button>
        </>
      )}
      {error ? <p role="alert" className="mt-2 mb-0 text-[13px] text-bad">{error}</p> : null}
    </Panel>
  );
}
