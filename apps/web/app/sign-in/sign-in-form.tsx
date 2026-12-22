"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client.ts";

type Method = "magic-link" | "password";

export function SignInForm() {
  const [method, setMethod] = useState<Method>("magic-link");

  return (
    <div className="flex flex-col gap-4">
      {method === "magic-link" ? <MagicLinkForm /> : <PasswordForm />}

      <p className="text-center text-[12px] text-muted">
        {method === "magic-link" ? (
          <button
            type="button"
            onClick={() => setMethod("password")}
            className="bg-transparent text-muted underline-offset-4 hover:underline"
          >
            Already set up? Sign in with a password
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setMethod("magic-link")}
            className="bg-transparent text-muted underline-offset-4 hover:underline"
          >
            Email me a sign-in link instead
          </button>
        )}
      </p>
    </div>
  );
}

function MagicLinkForm() {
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

function PasswordForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);

    const supabase = createClient();
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (signInError) {
      setError(signInError.message);
      setBusy(false);
      return;
    }

    // The server decides what comes next: the Home page sends an account with
    // no verified factor, or a session still at aal1, on to /mfa. Password
    // sign-in is not a way around the second factor.
    router.push("/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <label htmlFor="pw-email" className="text-[13px] text-muted">
        Email address
      </label>
      <input
        id="pw-email"
        name="email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="rounded-[10px] border border-line-strong bg-field px-3.5 py-3 text-[13px] text-ink"
      />

      <label htmlFor="pw-password" className="text-[13px] text-muted">
        Password
      </label>
      <input
        id="pw-password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className="rounded-[10px] border border-line-strong bg-field px-3.5 py-3 text-[13px] text-ink"
      />

      {error ? (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={busy || email.length === 0 || password.length === 0}
        className="mt-1 rounded-[10px] bg-accent px-4 py-3 text-[13px] font-semibold text-ground disabled:opacity-60"
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
