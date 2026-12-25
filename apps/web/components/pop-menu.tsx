"use client";

/** A button with a small menu under it. A click outside, Escape or a choice closes it. */

import { useId, useRef } from "react";

export const MENU_ITEM = "block w-full rounded-[8px] bg-transparent px-3 py-2.5 text-left text-[13px] hover:bg-line";

const GAP = 6;
/** Kept clear of the sides of the window. */
const EDGE = 12;

export function PopMenu({ label, icon, className, box: look = "min-w-[170px] p-1.5", onOpen, children }: {
  label: string;
  icon: React.ReactNode;
  className: string;
  /** The box's own look. */
  box?: string;
  onOpen?: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** Right edges in line, as far as it fits. Its height is known once it is open; without room below, it goes above. */
  const place = () => {
    const by = button.current!.getBoundingClientRect();
    const box = menu.current!;
    const below = by.bottom + GAP;
    const wide = document.documentElement.clientWidth;
    const right = Math.max(EDGE, Math.min(wide - by.right, wide - EDGE - box.offsetWidth));
    box.style.right = `${right}px`;
    // How far from its right edge the middle of the button is, for a box that points at it.
    box.style.setProperty("--button", `${wide - right - (by.left + by.right) / 2}px`);
    box.style.top = `${below + box.offsetHeight > window.innerHeight ? by.top - GAP - box.offsetHeight : below}px`;
  };
  return (
    <>
      <button ref={button} type="button" popoverTarget={id} aria-label={label} title={label} className={className}>{icon}</button>
      <div
        ref={menu} id={id} popover="auto" aria-label={label}
        onBeforeToggle={(e) => { if (e.newState === "open") { place(); onOpen?.(); } }}
        onToggle={(e) => { if (e.newState === "open") place(); }}
        onClick={(e) => { if ((e.target as HTMLElement).closest("a, button")) menu.current?.hidePopover(); }}
        className={`fixed inset-auto m-0 rounded-[12px] border border-line-strong bg-card-raised text-ink shadow-xl ${look}`}
      >
        {children}
      </div>
    </>
  );
}
