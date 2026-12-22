import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";

export default async function HomePage() {
  const session = await readSession();

  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-4 px-6 py-16">
      <h1 className="m-0 text-2xl font-bold tracking-[-0.01em]">
        Signed in, second factor confirmed
      </h1>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
        <dt className="text-muted">Account</dt>
        <dd className="m-0 font-mono">{session.email}</dd>
        <dt className="text-muted">User id</dt>
        <dd className="m-0 font-mono break-all">{session.userId}</dd>
        <dt className="text-muted">Assurance level</dt>
        <dd className="m-0 font-mono">{session.currentLevel}</dd>
      </dl>
      <p className="text-[13px] text-muted">
        The Home screen itself is the next stage. This page exists so the
        sign-in chain can be proven before anything depends on it.
      </p>
      <form action="/auth/sign-out" method="post">
        <button
          type="submit"
          className="rounded-[10px] border border-line-strong bg-transparent px-4 py-2.5 text-[13px] text-ink"
        >
          Sign out
        </button>
      </form>
    </main>
  );
}
