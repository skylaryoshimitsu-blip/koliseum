import { redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { MfaFlow } from "./mfa-flow.tsx";

export const metadata = { title: "Second factor · Koliseum" };

export default async function MfaPage() {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  // Already at aal2 with a factor enrolled: nothing to do here.
  if (!session.needsEnrolment && !session.needsSecondFactor) redirect("/");

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <h1 className="m-0 text-2xl font-bold tracking-[-0.01em]">
        {session.needsEnrolment ? "Set up your authenticator" : "Authenticator code"}
      </h1>
      <p className="mt-2 mb-6 text-[13px] text-muted">
        {session.needsEnrolment
          ? "Scan this with an authenticator app, then enter the six-digit code it shows."
          : "Enter the six-digit code from your authenticator app. This is asked for on every session."}
      </p>
      <MfaFlow mode={session.needsEnrolment ? "enrol" : "challenge"} />
    </main>
  );
}
