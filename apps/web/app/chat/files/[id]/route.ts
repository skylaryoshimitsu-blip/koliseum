/**
 * Opens a file from a chat: a redirect to a storage link that lasts a minute.
 * Both the row and the link are read as the signed-in owner, so anyone else
 * gets a 404.
 */

import { NextResponse } from "next/server";
import type { MessageFileRow } from "@koliseum/core";
import { createClient } from "@/lib/supabase/server.ts";

const LINK_SECONDS = 60;

export async function GET(_: Request, { params }: RouteContext<"/chat/files/[id]">) {
  const { id } = await params;
  const supabase = await createClient();
  const { data } = await supabase.from("message_files").select("*").eq("id", id).maybeSingle();
  const file = data as MessageFileRow | null;
  const link = file && await supabase.storage.from("chat-files")
    // A browser guesses a text file's encoding wrong, so that one is downloaded, as a zip is.
    .createSignedUrl(file.path, LINK_SECONDS, file.kind === "text" || file.kind === "zip" ? { download: file.name } : {});
  if (!link?.data) return new NextResponse("Not found", { status: 404 });
  return NextResponse.redirect(link.data.signedUrl, { headers: { "cache-control": "private, no-store" } });
}
