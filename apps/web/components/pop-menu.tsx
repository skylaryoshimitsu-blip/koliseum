"use client";

/** A button with a small menu under it. A click outside, Escape or a choice closes it. */

import { useId, useRef } from "react";

export const MENU_ITEM = "block w-full rounded-[8px] bg-transparent px-3 py-2.5 text-left text-[13px] hover:bg-line";

const GAP = 6;

export function PopMenu({ label, icon, className, children }: {
  label: string;
  icon: React.ReactNode;
  className: string;
  children: React.ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** Right edges in line. Its height is known once it is open; without room below, it goes above. */
  const place = () => {
    const by = button.current!.getBoundingClientRect();
    const box = menu.current!;
    const below = by.bottom + GAP;
    box.style.right = `${document.documentElement.clientWidth - by.right}px`;
    box.style.top = `${below + box.offsetHeight > window.innerHeight ? by.top - GAP - box.offsetHeight : below}px`;
  };
  return (
    <>
      <button ref={button} type="button" popoverTarget={id} aria-label={label} title={label} className={className}>{icon}</button>
      <div
        ref={menu} id={id} popover="auto" aria-label={label}
        onBeforeToggle={(e) => { if (e.newState === "open") place(); }}
        onToggle={(e) => { if (e.newState === "open") place(); }}
        onClick={() => menu.current?.hidePopover()}
        className="fixed inset-auto m-0 min-w-[170px] rounded-[12px] border border-line-strong bg-card-raised p-1.5 text-ink shadow-xl"
      >
        {children}
      </div>
    </>
  );
}
