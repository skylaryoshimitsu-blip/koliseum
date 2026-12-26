/** What can be attached to a message. The database enforces these too, except the pages. */

export type FileKind = "image" | "pdf" | "text" | "zip";

export const FILE_LIMITS = {
  perMessage: 5,
  bytes: 5 * 1024 * 1024,
  textBytes: 200_000,
  /** Each page costs up to about 4,500 tokens, again whenever the provider's cache has expired. */
  pdfPages: 50,
};

/**
 * How many pages a PDF has, or null when that cannot be told, as with a locked
 * one. Page entries are either in plain sight or inside compressed object streams.
 */
export async function pdfPages(bytes: Uint8Array): Promise<number | null> {
  const raw = latin1(bytes);
  let count = countPages(raw);
  for (const { index, 0: head } of raw.matchAll(/\/Type\s*\/ObjStm\b[^]{0,400}?stream\r?\n/g)) {
    const start = index + head.length;
    const end = raw.indexOf("endstream", start);
    if (end > 0) count += countPages(await inflate(bytes.subarray(start, end)));
  }
  return count || null;
}

const countPages = (text: string) => text.match(/\/Type\s*\/Page(?![\w])/g)?.length ?? 0;
const latin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

/** Keeps what came out before an error: the line break before "endstream" counts as one. */
async function inflate(bytes: Uint8Array): Promise<string> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text;
      text += latin1(value);
    }
  } catch {
    return text;
  }
}
