/** One chat, or what a new one needs, for the floating chat. Read as the signed-in owner. */

import { loadOpenChat } from "@/lib/data.ts";
import { readSession } from "@/lib/supabase/server.ts";

export async function GET(request: Request) {
  const session = await readSession();
  if (!session.userId || session.needsEnrolment || session.needsSecondFactor) return new Response("Not found", { status: 404 });
  const id = new URL(request.url).searchParams.get("id");
  return Response.json(await loadOpenChat(id && /^[0-9a-f-]{36}$/.test(id) ? id : null), { headers: { "cache-control": "private, no-store" } });
}
