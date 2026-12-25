"use client";

/**
 * The morning brief: a box over the page after signing in and when a new brief
 * arrives, then a tab on the right edge that brings it back.
 */

import { useEffect, useRef } from "react";
import { briefSections } from "@koliseum/core";
import { sinceWords } from "./bits.tsx";

const SEEN = "brief-seen";

export function MorningBrief({ brief, signedInAt, at }: { brief: { output: string; at: string }; signedInAt: string | null; at: Date }) {
  const box = useRef<HTMLDialogElement>(null);
  const showing = `${signedInAt} ${brief.at}`;
  useEffect(() => {
    if (localStorage.getItem(SEEN) === showing) return;
    localStorage.setItem(SEEN, showing);
    if (!box.current?.open) box.current?.showModal();
  }, [showing]);

  return (
    <>
      {/* Its text runs downwards, so px is the space above and below. */}
      <button
        type="button" onClick={() => box.current?.showModal()}
        className="fixed top-1/2 right-0 z-10 -translate-y-1/2 rounded-l-[10px] border border-r-0 border-line-strong bg-card-raised px-3.5 py-1 text-[12px] whitespace-nowrap text-muted hover:text-ink [writing-mode:vertical-rl]"
      >
        Morning brief
      </button>
      {/* The inside covers the whole box, so a click on the dialog itself is one outside it. */}
      <dialog
        ref={box} aria-labelledby="brief-title" onClick={(e) => { if (e.target === box.current) box.current.close(); }}
        className="brief m-auto max-h-[85dvh] w-[min(620px,calc(100vw-32px))] overflow-y-auto rounded-[14px] border border-line-strong bg-card p-0 text-ink backdrop:bg-black/60"
      >
        <div className="p-5">
          <div className="mb-4 flex items-center gap-3">
            <h2 id="brief-title" className="m-0 text-[17px] font-semibold">Morning brief</h2>
            <span className="text-[12px] text-faint">{sinceWords(brief.at, at)}</span>
            <button type="button" onClick={() => box.current?.close()} className="ml-auto rounded-[8px] border border-line-strong bg-transparent px-3 py-1.5 text-[13px] text-ink">Close</button>
          </div>
          <div className="flex flex-col gap-4">
            {briefSections(brief.output).map(({ heading, items }) => (
              <div key={heading} className="min-w-0">
                <h3 className="m-0 mb-1 text-[12px] font-medium text-faint">{heading}</h3>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
                  {items.map((parts, i) => (
                    <li key={i} className="break-words">
                      {parts.map(({ text, url }, j) => url
                        ? <a key={j} href={url} target="_blank" rel="noreferrer">{text}</a>
                        : <span key={j}>{text}</span>)}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </dialog>
    </>
  );
}
