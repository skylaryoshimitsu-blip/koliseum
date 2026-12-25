"use client";

/** Alerts on this phone or computer, also while Koliseum is closed. In Settings. */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { PushDeviceRow } from "@/lib/shapes.ts";
import { removePushDevice, savePushDevice } from "@/app/actions.ts";
import { callFunction, wordsOf } from "@/lib/call-function.ts";
import { Panel, QUIET, SOLID, sinceWords } from "./bits.tsx";

type Here =
  /** `endpoint` is what this browser is signed up under, or null. */
  | { state: "ready"; endpoint: string | null }
  | { state: "looking" | "add-first" | "blocked" | "cannot" };

const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function deviceName(): string {
  const ua = navigator.userAgent;
  if (apple()) return /iPhone/.test(ua) ? "iPhone" : "iPad";
  if (/Android/.test(ua)) return "Android";
  const system = /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Computer";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : "Safari";
  return `${system}, ${browser}`;
}

async function look(): Promise<Here> {
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    // Safari on an iPhone only has them once Koliseum is on the Home Screen.
    return { state: apple() && !window.matchMedia("(display-mode: standalone)").matches ? "add-first" : "cannot" };
  }
  if (Notification.permission === "denied") return { state: "blocked" };
  const worker = await navigator.serviceWorker.getRegistration();
  return { state: "ready", endpoint: (await worker?.pushManager.getSubscription())?.endpoint ?? null };
}

export function PhoneAlerts({ devices, now }: { devices: PushDeviceRow[]; now: Date }) {
  const router = useRouter();
  const [here, setHere] = useState<Here>({ state: "looking" });
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
  useEffect(() => { look().then(setHere, () => setHere({ state: "cannot" })); }, []);

  const mine = here.state === "ready" ? devices.find((d) => d.endpoint === here.endpoint) : undefined;

  const doing = (what: string, work: () => Promise<string>) => async () => {
    setBusy(what);
    setSaid(null);
    try {
      setSaid({ ok: true, words: await work() });
    } catch (error) {
      setSaid({ ok: false, words: wordsOf(error) });
    }
    setHere(await look().catch(() => ({ state: "cannot" as const })));
    router.refresh();
    setBusy(null);
  };

  const turnOn = doing("on", async () => {
    // First, while the tap still counts: a phone only asks right after one.
    if (await Notification.requestPermission() !== "granted") throw new Error("Alerts were not allowed.");
    const { key } = await callFunction<{ key: string }>("alerts", { action: "key" });
    await navigator.serviceWorker.register("/sw.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    await (await pushManager.getSubscription())?.unsubscribe();
    const made = (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => {
      throw new Error("This browser could not sign up for alerts. Try again.");
    })).toJSON();
    const saved = await savePushDevice({
      endpoint: made.endpoint!, p256dh: made.keys!["p256dh"]!, auth: made.keys!["auth"]!, label: deviceName(),
    });
    if (!saved.ok) throw new Error(saved.error ?? "That could not be saved. Try again.");
    return "Alerts are on. Send a test to see one.";
  });
  const remove = (device: PushDeviceRow) => doing(device.id, async () => {
    if (device === mine) {
      const worker = await navigator.serviceWorker.getRegistration();
      await (await worker?.pushManager.getSubscription())?.unsubscribe();
    }
    const gone = await removePushDevice(device.id);
    if (!gone.ok) throw new Error(gone.error ?? "That could not be removed. Try again.");
    return device === mine ? "Alerts are off on this device." : `${device.label} gets no more alerts.`;
  });
  const test = (device: PushDeviceRow) => doing("test", async () => {
    await callFunction("alerts", { action: "test", device: device.id });
    return "Sent. It should show up within a few seconds.";
  });

  return (
    <Panel title="Phone alerts">
      <p className="mt-0 mb-3 text-[13px] text-muted">Alerts on your phone or computer, also while Koliseum is closed. Turn them on once on each device.</p>
      {here.state === "add-first" ? (
        <div className="text-[13px]">
          <p className="mt-0 mb-1.5">On an iPhone or iPad, Koliseum has to be on your Home Screen first:</p>
          <ol className="m-0 flex list-decimal flex-col gap-1 pl-5">
            <li>Tap <b>Share</b>, the square with an arrow, in Safari.</li>
            <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open Koliseum from the new icon and sign in.</li>
            <li>Come back to this page there, and tap <b>Turn on for this device</b>.</li>
          </ol>
        </div>
      ) : here.state === "blocked" ? (
        <p className="m-0 text-[13px] text-warn">Alerts from Koliseum are blocked on this device. Allow them in its notification settings, then reload this page.</p>
      ) : here.state === "cannot" ? (
        <p className="m-0 text-[13px] text-muted">This browser can&rsquo;t show alerts. On an iPhone, it needs iOS 16.4 or later.</p>
      ) : here.state === "ready" ? (
        <div className="flex flex-wrap items-center gap-3">
          {mine
            ? <button type="button" disabled={busy !== null} onClick={test(mine)} className={QUIET}>{busy === "test" ? "Sending…" : "Send a test"}</button>
            : <button type="button" disabled={busy !== null} onClick={turnOn} className={SOLID}>{busy === "on" ? "Turning on…" : "Turn on for this device"}</button>}
        </div>
      ) : null}
      {said ? <p role={said.ok ? "status" : "alert"} className={`mt-3 mb-0 text-[13px] ${said.ok ? "text-good" : "text-bad"}`}>{said.words}</p> : null}
      {devices.length > 0 ? (
        <ul className="mt-4 mb-0 flex list-none flex-col border-t border-line p-0">
          {devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 border-b border-line py-2 text-[13px] last:border-b-0 last:pb-0">
              <span>{d.label}{d === mine ? <span className="text-muted"> · this device</span> : null}</span>
              <span className="text-[12px] text-faint">turned on {sinceWords(d.created_at, now)}</span>
              <button type="button" disabled={busy !== null} onClick={remove(d)} aria-label={`Turn off for ${d.label}`} className={`${QUIET} ml-auto`}>
                {busy === d.id ? "Turning off…" : "Turn off"}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
