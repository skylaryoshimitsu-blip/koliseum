/** The newest alerts, for the box under the bell. */

import { createClient, readSession } from "@/lib/supabase/server.ts";

const SHOWN = 20;

export async function GET() {
  const session = await readSession();
  if (!session.userId || session.needsEnrolment || session.needsSecondFactor) return new Response("Not found", { status: 404 });
  const { data, error } = await (await createClient()).from("alerts").select("id, kind, title, body, at, read_at")
    .order("at", { ascending: false }).order("id").limit(SHOWN);
  if (error) return new Response("Could not read", { status: 500 });
  return Response.json(data, { headers: { "cache-control": "private, no-store" } });
}
