"use client";

/**
 * Brings old chats over from a Claude or ChatGPT export.
 *
 * The file is opened here in the browser and only the text of the chats is sent
 * to the database, so an export full of pictures never has to be uploaded.
 */

import Link from "next/link";
import { useState } from "react";
import { batches, chatSize, readExport, type ExportFile, type ImportSource } from "@koliseum/core";
import { createClient } from "@/lib/supabase/client.ts";

const NAME: Record<ImportSource, string> = { claude: "Claude", chatgpt: "ChatGPT" };
const NOT_AN_EXPORT = "No conversations were found in that file. If it is a list of download links, download the file named conversations from it and pick that.";

type Stage =
  | { at: "pick"; error?: string }
  | { at: "reading" }
  | { at: "ready"; found: ExportFile }
  | { at: "saving"; found: ExportFile; done: number }
  | { at: "done"; found: ExportFile; done: number; added: number; error?: string };

export function ImportChats() {
  const [stage, setStage] = useState<Stage>({ at: "pick" });

  async function read(file: File) {
    setStage({ at: "reading" });
    try {
      const found = await openExport(file);
      setStage(found ? { at: "ready", found } : { at: "pick", error: NOT_AN_EXPORT });
    } catch {
      setStage({ at: "pick", error: "That file could not be opened. It may not have finished downloading." });
    }
  }

  async function save(found: ExportFile) {
    const supabase = createClient();
    let done = 0;
    let added = 0;
    setStage({ at: "saving", found, done });
    for (const batch of batches(found.chats)) {
      const { data, error } = await supabase.rpc("import_chats", { source: found.source, chats: batch });
      if (error) return setStage({ at: "done", found, done, added, error: error.message });
      done += batch.length;
      added += Number(data);
      setStage({ at: "saving", found, done });
    }
    setStage({ at: "done", found, done, added });
  }

  return (
    <div className="flex max-w-[640px] flex-col gap-4 px-5 py-6 text-[14px] sm:px-8 sm:py-7">
      <div>
        <Link href="/chat" className="text-[13px]">← Chat</Link>
        <h1 className="mt-2 mb-0 text-[26px] font-bold tracking-[-0.01em]">Import old chats</h1>
      </div>
      <p className="m-0 text-muted">
        Pick the zip file from a Claude or ChatGPT data export. Only the text of your chats is saved.
        Pictures and files stay on your computer; their names are kept. Nothing is sent to a model.
      </p>

      {stage.at === "pick" ? (
        <>
          <input
            type="file"
            accept=".zip,.json"
            aria-label="Export file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void read(file);
            }}
            className="rounded-[8px] border border-line-strong bg-field p-3 text-[13px] text-ink"
          />
          {stage.error ? <p role="alert" className="m-0 text-bad">{stage.error}</p> : null}
        </>
      ) : null}
      {stage.at === "reading" ? <p role="status" className="m-0 animate-pulse">Reading the file…</p> : null}
      {stage.at === "ready" ? (
        <>
          <Found found={stage.found} />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={stage.found.chats.length === 0}
              onClick={() => void save(stage.found)}
              className="rounded-[8px] border-0 bg-accent px-3 py-2 text-[13px] font-semibold text-ground disabled:opacity-50"
            >
              Import {count(stage.found.chats.length, "chat")}
            </button>
            <button
              type="button"
              onClick={() => setStage({ at: "pick" })}
              className="rounded-[8px] border border-line-strong bg-card px-3 py-2 text-[13px] text-ink"
            >
              Pick another file
            </button>
          </div>
        </>
      ) : null}
      {stage.at === "saving" ? (
        <>
          <progress max={stage.found.chats.length} value={stage.done} aria-label="Import progress" className="w-full" />
          <p role="status" className="m-0">
            {stage.done.toLocaleString("en-US")} of {count(stage.found.chats.length, "chat")}. Keep this page open.
          </p>
        </>
      ) : null}
      {stage.at === "done" ? (
        <>
          {stage.error ? (
            <p role="alert" className="m-0 text-bad">
              {stage.error} Stopped after {stage.done.toLocaleString("en-US")} of {count(stage.found.chats.length, "chat")}.
              Import the same file again to carry on; nothing is added twice.
            </p>
          ) : null}
          <p role="status" className="m-0">
            {count(stage.added, "chat")} imported from {NAME[stage.found.source]}.
            {stage.done > stage.added ? ` ${count(stage.done - stage.added, "chat")} already here.` : ""}
          </p>
          <div className="flex gap-4">
            <Link href="/chat">Go to Chat</Link>
            <button
              type="button"
              onClick={() => setStage({ at: "pick" })}
              className="border-0 bg-transparent p-0 text-accent hover:text-accent-bright"
            >
              Import another file
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Found({ found }: { found: ExportFile }) {
  const messages = found.chats.reduce((sum, c) => sum + c.messages.length, 0);
  const megabytes = found.chats.reduce((sum, c) => sum + chatSize(c), 0) / 1e6;
  return (
    <p className="m-0">
      Found {count(found.chats.length, "chat")} from {NAME[found.source]}: {count(messages, "message")},{" "}
      about {megabytes < 0.1 ? "0.1" : megabytes.toFixed(1)} MB of text.
      {found.empty > 0 ? ` ${count(found.empty, "chat")} had no text and will be left out.` : ""}
    </p>
  );
}

const count = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/** Large exports are split over several conversations files; they are read one at a time. */
async function openExport(file: File): Promise<ExportFile | null> {
  if (!/\.zip$/i.test(file.name)) return readExport(JSON.parse(await file.text()));

  const { BlobReader, TextWriter, ZipReader } = await import("@zip.js/zip.js");
  const zip = new ZipReader(new BlobReader(file));
  let all: ExportFile | null = null;
  try {
    for (const entry of await zip.getEntries()) {
      if (entry.directory || !/(^|\/)conversations[^/]*\.json$/i.test(entry.filename)) continue;
      const part = readExport(JSON.parse(await entry.getData(new TextWriter())));
      if (!part) continue;
      if (!all) all = part;
      else if (part.source === all.source) {
        all = { source: all.source, chats: all.chats.concat(part.chats), empty: all.empty + part.empty };
      }
    }
  } finally {
    await zip.close();
  }
  return all;
}
