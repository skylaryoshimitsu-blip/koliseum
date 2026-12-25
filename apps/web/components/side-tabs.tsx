"use client";

/**
 * The tabs on the right edge of Home. Each opens its box over the page; a click
 * outside puts it back. The morning brief also opens by itself after signing in
 * and when a new one arrives.
 */

import { useEffect, useRef } from "react";
import { briefSections } from "@koliseum/core";
import { sinceWords } from "./bits.tsx";

const SEEN = "brief-seen";

export function SideTabs({ children }: { children: React.ReactNode }) {
  return <div className="fixed top-1/2 right-0 z-10 flex -translate-y-1/2 flex-col items-end gap-2">{children}</div>;
}

export function SideTab({ title, count = 0, note, popUp, children }: {
  title: string;
  /** Shown on the tab, so it says something while folded. */
  count?: number;
  note?: string;
  /** Opens by itself once for each new value. */
  popUp?: string;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!popUp || localStorage.getItem(SEEN) === popUp) return;
    localStorage.setItem(SEEN, popUp);
    if (!box.current?.open) box.current?.showModal();
  }, [popUp]);

  return (
    <>
      {/* Its text runs downwards, so px is the space above and below. */}
      <button
        type="button" onClick={() => box.current?.showModal()}
        className="rounded-l-[10px] border border-r-0 border-line-strong bg-card-raised px-3.5 py-1 text-[12px] whitespace-nowrap text-muted hover:text-ink [writing-mode:vertical-rl]"
      >
        {title}{count > 0 ? ` (${count})` : ""}
      </button>
      {/* The inside covers the whole box, so a click on the dialog itself is one outside it. */}
      <dialog
        ref={box} aria-label={title} onClick={(e) => { if (e.target === box.current) box.current.close(); }}
        className="side-box m-auto max-h-[85dvh] w-[min(620px,calc(100vw-32px))] overflow-y-auto rounded-[14px] border border-line-strong bg-card p-0 text-ink backdrop:bg-black/60"
      >
        <div className="p-5">
          <div className="mb-4 flex items-center gap-3">
            <h2 className="m-0 text-[17px] font-semibold">{title}</h2>
            {note ? <span className="text-[12px] text-faint">{note}</span> : null}
            <button type="button" onClick={() => box.current?.close()} className="ml-auto rounded-[8px] border border-line-strong bg-transparent px-3 py-1.5 text-[13px] text-ink">Close</button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}

export function MorningBrief({ brief, signedInAt, at }: { brief: { output: string; at: string }; signedInAt: string | null; at: Date }) {
  return (
    <SideTab title="Morning brief" note={sinceWords(brief.at, at)} popUp={`${signedInAt} ${brief.at}`}>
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
    </SideTab>
  );
}
