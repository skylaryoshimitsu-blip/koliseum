/** Turns a chat's saved messages into what the model is sent, with their files read in. */

import { Buffer } from "node:buffer";
import type { ModelFile, ModelMessage } from "../adapters/models.ts";
import { pdfPages } from "./files.ts";
import type { ChatModelRow, HistoryMessage } from "./types.ts";
import { zipText } from "./zip.ts";

const IMAGE_TOKENS = 3_000;
const PAGE_TOKENS = 3_500;

export async function readAttachments(
  history: HistoryMessage[],
  /** What the model can read besides text. */
  reads: ChatModelRow["files"],
  download: (path: string) => Promise<Uint8Array>,
): Promise<ModelMessage[]> {
  return await Promise.all(history.map(async ({ role, content, files = [] }): Promise<ModelMessage> => {
    const parts = await Promise.all(files.map(async ({ path, name, kind }): Promise<string | ModelFile> => {
      const title = JSON.stringify(name);
      if (kind === "text") return `<file name=${title}>\n${new TextDecoder().decode(await download(path))}\n</file>`;
      if (kind === "zip") return `<zip name=${title}>\n${await zipText(await download(path))}\n</zip>`;
      // Attached for a model that could; the chat has since moved to one that cannot.
      if (!reads.includes(kind)) return `<file name=${title}>You cannot read this kind of file. Say so if it matters.</file>`;
      const bytes = await download(path);
      return {
        kind, name, data: Buffer.from(bytes).toString("base64"),
        mediaType: kind === "pdf" ? "application/pdf" : bytes[0] === 0x89 ? "image/png" : "image/jpeg",
        tokens: kind === "pdf" ? (await pdfPages(bytes) ?? 1) * PAGE_TOKENS : IMAGE_TOKENS,
      };
    }));
    const sent = parts.filter((p) => typeof p !== "string");
    const text = [...parts.filter((p) => typeof p === "string"), content].filter(Boolean).join("\n\n");
    return { role, content: text, ...(sent.length > 0 ? { files: sent } : {}) };
  }));
}
