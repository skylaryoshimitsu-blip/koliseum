"use client";

/* eslint-disable @next/next/no-img-element -- private files behind a sign-in; the image optimiser cannot fetch them. */

/**
 * Files attached to a chat message: made ready in the browser, uploaded to the
 * private chat-files bucket when the message is sent, and shown in the chat.
 */

import { FILE_LIMITS, pdfPages, type FileKind } from "@koliseum/core";
import type { createClient } from "@/lib/supabase/client.ts";

/** What the chat needs to show one, sent or not. */
export interface ShownFile {
  id: string;
  name: string;
  kind: FileKind;
  /** A local copy to show, before it is saved. */
  preview?: string;
}

export interface DraftFile extends ShownFile {
  blob: Blob;
  uploaded: boolean;
}

/** Large enough to read a full-page screenshot; providers shrink anything bigger. */
const MAX_EDGE = 2_000;
const MAX_PNG_BYTES = 1_500_000;

/** Checks a file and gets it ready to send. Throws a sentence for the owner. */
export async function prepareFile(file: File): Promise<DraftFile> {
  const draft = { id: crypto.randomUUID(), name: file.name.slice(0, 200) || "file", uploaded: false };
  if (/^\.env(\.(?!example$|sample$)|$)/i.test(file.name)) throw new Error(`${draft.name} holds secrets, so it was not attached.`);
  if (/^image\/(?!svg)/.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    const blob = await shrink(file, draft.name);
    return { ...draft, kind: "image", blob, preview: URL.createObjectURL(blob) };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > FILE_LIMITS.bytes) throw new Error(`${draft.name} is too big. A PDF can be up to 5 MB.`);
    const pages = await pdfPages(new Uint8Array(await file.arrayBuffer()));
    if (pages === null) throw new Error(`${draft.name} could not be opened. It may be locked with a password.`);
    if (pages > FILE_LIMITS.pdfPages) {
      throw new Error(`${draft.name} has ${pages} pages. The limit is ${FILE_LIMITS.pdfPages}, because every page costs money to read.`);
    }
    return { ...draft, kind: "pdf", blob: new Blob([file], { type: "application/pdf" }) };
  }
  if (/\.zip$/i.test(file.name)) {
    if (file.size > FILE_LIMITS.bytes) throw new Error(`${draft.name} is too big. A zip can be up to 5 MB.`);
    const { zipProblem } = await import("@koliseum/core/zip");
    const problem = await zipProblem(new Uint8Array(await file.arrayBuffer()));
    if (problem) throw new Error(`${draft.name} ${problem}`);
    return { ...draft, kind: "zip", blob: new Blob([file], { type: "application/zip" }) };
  }
  if (file.size > FILE_LIMITS.textBytes) {
    throw new Error(`${draft.name} cannot be attached. Use an image, a PDF, a zip, or a text file up to 200 KB.`);
  }
  // Anything else is text if it reads as text: code, logs, CSV, JSON, Markdown.
  const text = await file.arrayBuffer().then((b) => new TextDecoder("utf-8", { fatal: true }).decode(b)).catch(() => null);
  if (text === null || text.includes("\0")) {
    throw new Error(`${draft.name} is not an image, a PDF or plain text. Save it as a PDF and attach that.`);
  }
  if (!text.trim()) throw new Error(`${draft.name} is empty.`);
  return { ...draft, kind: "text", blob: new Blob([text], { type: "text/plain" }) };
}

/** Redraws a picture at a sensible size. That also drops where and when a photo was taken. */
async function shrink(file: File, name: string): Promise<Blob> {
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) throw new Error(`${name} could not be opened as a picture.`);
  const scale = Math.min(1, MAX_EDGE / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const paper = canvas.getContext("2d");
  if (!paper) throw new Error(`${name} could not be opened as a picture.`);
  // JPEG has no transparency; without this it turns black.
  paper.fillStyle = "#fff";
  paper.fillRect(0, 0, canvas.width, canvas.height);
  paper.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const save = (type: string) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.85));
  // PNG keeps the text in a screenshot sharp; a photo is far smaller as JPEG.
  const png = file.type === "image/png" ? await save("image/png") : null;
  const blob = png && png.size <= MAX_PNG_BYTES ? png : await save("image/jpeg");
  if (!blob) throw new Error(`${name} could not be opened as a picture.`);
  return blob;
}

/** Once per file, so sending again after a failure does not upload it twice. */
export async function uploadFile(supabase: ReturnType<typeof createClient>, file: DraftFile): Promise<void> {
  if (file.uploaded) return;
  const { error } = await supabase.storage.from("chat-files").upload(file.id, file.blob, { contentType: file.blob.type });
  if (error) throw new Error(`${file.name} could not be uploaded. Try again.`);
  file.uploaded = true;
}

export function DraftFiles({ files, onRemove }: { files: DraftFile[]; onRemove: (id: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attached files" className="m-0 flex list-none flex-wrap gap-2 p-0">
      {files.map((f) => (
        <li key={f.id} className="flex max-w-full items-center gap-2 rounded-[8px] border border-line bg-card py-1 pr-1 pl-2 text-[12px]">
          {f.preview ? <img src={f.preview} alt="" className="h-8 w-8 flex-none rounded-[4px] object-cover" /> : null}
          <span className="truncate">{f.name}</span>
          <button
            type="button"
            aria-label={`Remove ${f.name}`}
            onClick={() => {
              if (f.preview) URL.revokeObjectURL(f.preview);
              onRemove(f.id);
            }}
            className="h-8 w-8 flex-none border-0 bg-transparent p-0 text-[16px] leading-none text-muted hover:text-ink"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SentFiles({ files }: { files: ShownFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Files" className="m-0 flex list-none flex-wrap gap-2 p-0">
      {files.map((f) => {
        const href = f.preview ?? `/chat/files/${f.id}`;
        return (
          <li key={f.id} className="max-w-full">
            <a href={href} target="_blank" rel="noreferrer" className="text-[13px] text-accent hover:text-accent-bright">
              {f.kind === "image"
                ? <img src={href} alt={f.name} loading="lazy" className="max-h-52 max-w-full rounded-[8px] border border-line" />
                : f.name}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
