/**
 * What a zip holds: checked in the browser before it is attached, and told to
 * the model in text. The zip itself goes to the agent whole, so what is cut
 * here is not lost.
 */

import { configure, Uint8ArrayReader, ZipReader, type FileEntry } from "@zip.js/zip.js";

// Neither the page's security rules nor a function allow it a worker.
configure({ useWebWorkers: false });

const MAX_ENTRIES = 1_000;
const MAX_FILE_CHARS = 40_000;
const MAX_CHARS = 150_000;
/** What an operating system adds on its own. */
const CLUTTER = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/;
const SECRETS = /(^|\/)\.env(\.(?!example$|sample$)[^/]*)?$/i;

/** Why a zip cannot be attached, as the end of a sentence about it. Null when it can. */
export async function zipProblem(bytes: Uint8Array): Promise<string | null> {
  return await withFiles(bytes, async (files) => {
    if (files.length === 0) return "is empty.";
    if (files.length > MAX_ENTRIES) return `holds ${files.length} files. The limit is ${MAX_ENTRIES}.`;
    if (files.some((f) => f.encrypted)) return "is locked with a password.";
    const secret = files.find((f) => SECRETS.test(f.filename));
    return secret ? `holds secrets (${secret.filename}), so it was not attached.` : null;
  }).catch(() => "could not be opened as a zip.");
}

/** The list of files, then the text of each that is text, notes first, until there is no room. */
export async function zipText(bytes: Uint8Array): Promise<string> {
  return await withFiles(bytes, async (files) => {
    const parts = [files.map((f) => `${f.filename} (${f.uncompressedSize} bytes)`).join("\n")];
    let room = MAX_CHARS;
    for (const file of [...files].sort((a, b) => Number(isNote(b)) - Number(isNote(a)))) {
      const title = JSON.stringify(file.filename);
      if (SECRETS.test(file.filename)) continue;
      const most = Math.min(MAX_FILE_CHARS, room);
      if (most <= 0) {
        parts.push("(No room for the rest here. The agent gets every file whole.)");
        break;
      }
      const start = await readStart(file, most);
      if (start === null) continue;
      room -= start.length;
      const cut = file.uncompressedSize > new TextEncoder().encode(start).length;
      parts.push(`<file name=${title}>\n${start}\n${cut ? "(Cut here. The agent gets the whole file.)\n" : ""}</file>`);
    }
    return parts.join("\n\n");
  }).catch(() => "This zip could not be opened. Say so.");
}

const isNote = (file: FileEntry) => /\.(md|txt)$/i.test(file.filename);

async function withFiles<T>(bytes: Uint8Array, use: (files: FileEntry[]) => Promise<T>): Promise<T> {
  const zip = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const entries = await zip.getEntries();
    return await use(entries.filter((e): e is FileEntry => !e.directory && !CLUTTER.test(e.filename)));
  } finally {
    await zip.close();
  }
}

/** The first characters of a file, or null when it is not text. Unpacks no more than that, whatever the zip says its size is. */
async function readStart(file: FileEntry, chars: number): Promise<string | null> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const enough = new AbortController();
  let text = "";
  let readable = true;
  await file.getData(new WritableStream<Uint8Array>({
    write(chunk) {
      if (!readable || text.length >= chars) return;
      try {
        text += decoder.decode(chunk, { stream: true });
      } catch {
        readable = false;
      }
      if (text.includes("\0")) readable = false;
      if (!readable || text.length >= chars) enough.abort();
    },
  }), { signal: enough.signal }).catch((error: unknown) => {
    if (!enough.signal.aborted) throw error;
  });
  return readable ? text.slice(0, chars) : null;
}
