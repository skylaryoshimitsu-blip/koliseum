"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client.ts";

interface Enrolment {
  factorId: string;
  qr: string;
  secret: string;
}

export function MfaFlow({ mode }: { mode: "enrol" | "challenge" }) {
  const router = useRouter();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Start the right flow once on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createClient();

      if (mode === "enrol") {
        const { data, error: enrolError } = await supabase.auth.mfa.enroll({
          factorType: "totp",
          friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
        });
        if (cancelled) return;
        if (enrolError) {
          setError(enrolError.message);
          return;
        }
        setEnrolment({
          factorId: data.id,
          qr: data.totp.qr_code,
          secret: data.totp.secret,
        });
        setFactorId(data.id);
        return;
      }

      const { data, error: listError } = await supabase.auth.mfa.listFactors();
      if (cancelled) return;
      if (listError) {
        setError(listError.message);
        return;
      }
      const verified = (data.totp ?? []).find((f) => f.status === "verified");
      if (!verified) {
        setError("No authenticator is enrolled on this account.");
        return;
      }
      setFactorId(verified.id);
    })();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!factorId) return;
    setError(null);
    setBusy(true);

    const supabase = createClient();
    const { data: challenge, error: challengeError } =
      await supabase.auth.mfa.challenge({ factorId });
    if (challengeError) {
      setError(challengeError.message);
      setBusy(false);
      return;
    }

    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId,
      challengeId: challenge.id,
      code: code.trim(),
    });
    if (verifyError) {
      setError(verifyError.message);
      setBusy(false);
      return;
    }

    router.push("/");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-5">
      {enrolment ? (
        <div className="flex flex-col gap-3 rounded-[12px] border border-line bg-card p-5">
          {/* Supabase returns the QR as an SVG data URL. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={enrolment.qr}
            alt="QR code for enrolling this account in an authenticator app"
            className="h-44 w-44 self-center rounded-[8px] bg-white p-2"
          />
          <p className="m-0 text-[12px] text-muted">
            Can&rsquo;t scan it? Enter this key by hand:
          </p>
          <code className="rounded-[8px] bg-field px-3 py-2 font-mono text-[12px] break-all">
            {enrolment.secret}
          </code>
        </div>
      ) : null}

      <form onSubmit={onSubmit} className="flex flex-col gap-3">
        <label htmlFor="code" className="text-[13px] text-muted">
          Six-digit code
        </label>
        <input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          className="rounded-[10px] border border-line-strong bg-field px-3.5 py-3 font-mono text-[16px] tracking-[0.3em] text-ink"
        />

        {error ? (
          <p role="alert" className="text-[13px] text-bad">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={busy || !factorId || code.length !== 6}
          className="mt-1 rounded-[10px] bg-accent px-4 py-3 text-[13px] font-semibold text-ground disabled:opacity-60"
        >
          {busy ? "Checking…" : mode === "enrol" ? "Confirm and continue" : "Continue"}
        </button>
      </form>

      <form action="/auth/sign-out" method="post">
        <button
          type="submit"
          className="bg-transparent text-[13px] text-muted underline-offset-4 hover:underline"
        >
          Sign out
        </button>
      </form>
    </div>
  );
}
