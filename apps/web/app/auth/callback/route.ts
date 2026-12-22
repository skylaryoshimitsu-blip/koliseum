/** Turns the magic link's code into a session, then sends the owner onward. */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server.ts";

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/";

  // Supabase reports a refused sign-in here, including sign-ups being off.
  const error = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");
  if (error) {
    const to = new URL("/sign-in", origin);
    to.searchParams.set("error", errorDescription ?? error);
    return NextResponse.redirect(to);
  }

  if (code) {
    const supabase = await createClient();
    const { error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);
    if (!exchangeError) {
      return NextResponse.redirect(new URL(next, origin));
    }
    const to = new URL("/sign-in", origin);
    to.searchParams.set("error", exchangeError.message);
    return NextResponse.redirect(to);
  }

  const to = new URL("/sign-in", origin);
  to.searchParams.set("error", "That link is missing its code. Request a new one.");
  return NextResponse.redirect(to);
}
