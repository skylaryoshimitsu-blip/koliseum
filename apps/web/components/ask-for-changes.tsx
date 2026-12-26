"use client";

/** On a task's page: sends a pull request back to an agent, with what should change. */

import { useRouter } from "next/navigation";
import { useState } from "react";
import { QUIET, SOLID } from "./bits.tsx";
import { requestChanges } from "@/app/actions.ts";

export function AskForChanges({ approval, url, number, unsent, onCancel }: {
  approval: string; url: string; number: number; unsent: string | null; onCancel: () => void;
}) {
  const router = useRouter();
  const [changes, setChanges] = useState(unsent ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setSending(true);
    setError(null);
    const result = await requestChanges(approval, url, changes).catch(() => ({ ok: false, error: undefined }));
    if (!result.ok) {
      setError(result.error ?? "That did not go through. Try again.");
      setSending(false);
    }
    router.refresh();
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex w-full flex-col items-start gap-2 rounded-[10px] border border-line bg-card p-3">
      <label htmlFor={`changes-${number}`} className="font-semibold">What should change?</label>
      {/* 16px, or an iPhone zooms in when it is tapped. */}
      <textarea
        id={`changes-${number}`} value={changes} onChange={(e) => setChanges(e.target.value)}
        rows={4} maxLength={4000} required autoFocus disabled={sending}
        className="w-full rounded-[8px] border border-line-strong bg-transparent p-2.5 text-[16px] text-ink"
      />
      <p className="m-0 text-[12px] text-muted">A new agent makes these changes on this same pull request. It uses your Claude plan.</p>
      {error ? <p role="alert" className="m-0 text-bad">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={sending || !changes.trim()} className={SOLID}>{sending ? "Sending…" : "Send to an agent"}</button>
        <button type="button" disabled={sending} onClick={onCancel} className={QUIET}>Cancel</button>
      </div>
    </form>
  );
}
