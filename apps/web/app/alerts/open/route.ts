/** Where a tap on an alert leads: marks it read and goes to what it is about. */

import { NextResponse, type NextRequest } from "next/server";
import { alertTarget, type OpenedAlert } from "@/lib/alert-target.ts";
import { createClient, readSession } from "@/lib/supabase/server.ts";

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const to = (path: string) => NextResponse.redirect(new URL(path, origin));
  const session = await readSession();
  if (!session.userId) return to("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) return to("/mfa");

  const id = searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return to("/alerts");
  const supabase = await createClient();
  const { data } = await supabase.from("alerts").select("title, body, href, key").eq("id", id).maybeSingle();
  if (!data) return to("/alerts");
  await supabase.rpc("read_alerts", { alert: id });
  return to(await alertTarget(supabase, data as OpenedAlert));
}
