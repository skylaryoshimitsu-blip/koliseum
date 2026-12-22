"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client.ts";

export function SignInForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setState("sending");

    const supabase = createClient();
    const { error: signInError } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback`,
        // Sign-ups are off; this makes the intent explicit rather than relying
        // on the project setting alone.
        shouldCreateUser: false,
      },
    });

    if (signInError) {
      setError(signInError.message);
      setState("idle");
      return;
    }
    setState("sent");
  }

  if (state === "sent") {
    return (
      <p
        role="status"
        className="rounded-[10px] border border-line bg-card px-4 py-3 text-[13px]"
      >
        If that address is the owner&rsquo;s, a sign-in link is on its way. The
        link lasts one hour and can be used once.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <label htmlFor="email" className="text-[13px] text-muted">
        Email address
      </label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="rounded-[10px] border border-line-strong bg-field px-3.5 py-3 text-[13px] text-ink"
      />

      {error ? (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={state === "sending"}
        className="mt-1 rounded-[10px] bg-accent px-4 py-3 text-[13px] font-semibold text-ground disabled:opacity-60"
      >
        {state === "sending" ? "Sending…" : "Email me a sign-in link"}
      </button>
    </form>
  );
}
