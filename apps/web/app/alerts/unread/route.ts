/** How many alerts are new, for the bell. */

import { createClient, readSession } from "@/lib/supabase/server.ts";

export async function GET() {
  const session = await readSession();
  if (!session.userId || session.needsEnrolment || session.needsSecondFactor) return new Response("Not found", { status: 404 });
  const { count, error } = await (await createClient()).from("alerts").select("id", { count: "exact", head: true }).is("read_at", null);
  if (error) return new Response("Could not count", { status: 500 });
  return Response.json({ count: count ?? 0 }, { headers: { "cache-control": "private, no-store" } });
}
