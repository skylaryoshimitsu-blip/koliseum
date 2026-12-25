"use client";

/** The person icon in the top right corner: Settings and Sign out. */

import Link from "next/link";
import { MENU_ITEM, PopMenu } from "./pop-menu.tsx";

export function UserMenu() {
  return (
    <PopMenu
      label="Your account"
      className="flex size-[38px] flex-none items-center justify-center rounded-full border border-blood bg-card p-0 text-ink hover:bg-card-raised"
      icon={(
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-4 4.5-5.5 8-5.5s6.5 1.5 8 5.5" />
        </svg>
      )}
    >
      <Link href="/settings" className={`${MENU_ITEM} text-ink hover:text-ink`}>Settings</Link>
      <form action="/auth/sign-out" method="post" className="mt-1.5">
        <button type="submit" className={`${MENU_ITEM} border border-blood`}>Sign out</button>
      </form>
    </PopMenu>
  );
}
