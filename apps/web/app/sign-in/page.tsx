import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { SignInForm } from "./sign-in-form.tsx";

export const metadata = { title: "Sign in · Koliseum" };

export default async function SignInPage({
  searchParams,
}: PageProps<"/sign-in">) {
  const session = await readSession();
  if (session.userId) redirect("/");

  const params = await searchParams;
  const raw = params["error"];
  const error = Array.isArray(raw) ? raw[0] : raw;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <div className="mb-8 flex items-center gap-3">
        <span
          className="flex size-7 items-center justify-center rounded-[7px] bg-accent"
          aria-hidden="true"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0f1115" strokeWidth="2.4">
            <path d="M4 12h4l3-7 3 14 3-7h3" />
          </svg>
        </span>
        <span className="text-[15px] font-bold">Koliseum</span>
      </div>

      <h1 className="m-0 text-2xl font-bold tracking-[-0.01em]">Sign in</h1>
      <p className="mt-2 mb-6 text-[13px] text-muted">
        This dashboard is for one account. A link is sent to the owner&rsquo;s
        address; any other address is refused.
      </p>

      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-[10px] border border-bad-line bg-card px-4 py-3 text-[13px] text-bad"
        >
          {error}
        </p>
      ) : null}

      <SignInForm />
    </main>
  );
}
