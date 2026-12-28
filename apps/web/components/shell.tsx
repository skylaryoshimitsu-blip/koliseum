"use client";

/**
 * The app frame: the left navigation rail from the Home mockup, plus the main
 * content area. Home and the project page both render inside it so the rail is
 * always present. On a phone the rail folds into one Menu button; on a computer
 * it can be folded away to a strip.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import type { Health } from "@koliseum/core";
import { Bell } from "./alerts.tsx";
import { ShowTarget } from "./show-target.tsx";
import { FIELD, HEALTH_LABEL } from "./bits.tsx";
import { FoldIcon, useFolds } from "./folds.tsx";
import { UserMenu } from "./user-menu.tsx";

export interface ShellProject {
  id: string;
  name: string;
  health: Health;
}

export interface EngineStatus {
  online: boolean;
  connectionsOk: number;
  connectionsTotal: number;
}

export function Shell({
  projects, engine, fill = false, children,
}: {
  projects: ShellProject[];
  engine: EngineStatus;
  /** The page takes what the screen has left and scrolls inside itself. */
  fill?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const onHome = pathname === "/";
  const router = useRouter();
  const current = projects.find((p) => pathname === `/projects/${p.id}`)?.id ?? "";
  const [open, setOpen] = useState(false);
  const { folds: { menu: away }, fold } = useFolds();

  return (
    <div className={`flex flex-col md:flex-row ${fill ? "h-dvh" : "min-h-screen"}`}>
      <nav
        aria-label="Main"
        className={`print:hidden flex max-h-dvh flex-none flex-col overflow-y-auto border-b border-line bg-panel px-3.5 py-3 md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0 md:py-5 ${away ? "md:w-[48px] md:px-0" : "md:w-[230px]"}`}
      >
        <div className={`flex items-center gap-2.5 px-2 md:pt-1 md:pb-4.5 ${away ? "md:justify-center md:px-0" : "md:pr-0"}`}>
          <span className={`text-[15px] font-bold tracking-[0.06em] ${away ? "md:hidden" : ""}`}>KOLISEUM</span>
          <button
            type="button" aria-expanded={!away} aria-controls="menu" aria-label={away ? "Show menu" : "Hide menu"}
            title={away ? "Show menu" : "Hide menu"} onClick={() => fold("menu", !away)}
            className={`hidden rounded-[8px] bg-transparent p-1.5 text-muted hover:bg-card hover:text-ink md:block ${away ? "" : "ml-auto"}`}
          >
            <FoldIcon />
          </button>
          <button
            type="button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}
            className="ml-auto rounded-[8px] border border-line-strong bg-transparent px-3.5 py-2 text-[13px] text-ink md:hidden"
          >
            {open ? "Close" : "Menu"}
          </button>
          <span className="flex gap-2.5 md:hidden"><Bell /><UserMenu /></span>
        </div>

        {/* Any link closes it again, also one to the page already open. */}
        <div
          id="menu" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) setOpen(false); }}
          className={`${open ? "flex" : "hidden"} flex-col gap-1 pt-3 md:flex-1 md:pt-0 ${away ? "md:hidden" : "md:flex"}`}
        >
          <NavLink href="/" label="Home" active={onHome} />
          <NavLink href="/projects" label="Projects" active={pathname === "/projects" || pathname.startsWith("/projects/")} />
          <NavLink href="/chat" label="Chat" active={pathname === "/chat" || pathname.startsWith("/chat/")} />
          <NavLink href="/inbox" label="Inbox" active={pathname === "/inbox"} />
          <NavLink href="/agents" label="Agents" active={pathname === "/agents"} />
          <NavLink href="/reports" label="Reports" active={pathname === "/reports"} />
          <NavLink href="/log" label="Log" active={pathname === "/log"} />

          {projects.length > 0 ? (
            <select
              aria-label="Jump to project" value={current}
              onChange={(e) => { setOpen(false); router.push(`/projects/${e.target.value}`); }}
              className={`${FIELD} my-3 w-full min-w-0 border-blood! text-[13px]`}
            >
              <option value="" disabled>Jump to project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.health === "healthy" ? "" : ` (${HEALTH_LABEL[p.health].toLowerCase()})`}</option>
              ))}
            </select>
          ) : null}

          <div className="mt-auto flex flex-col gap-1.5 rounded-[10px] border border-line px-2.5 py-3 text-[12px] text-muted">
            <span className="flex items-center gap-2">
              <span
                className={`size-2 rounded-full ${engine.online ? "bg-good" : "bg-warn"}`}
                aria-hidden="true"
              />
              {engine.online ? "Engine online" : "Engine quiet"}
            </span>
            <span>
              {engine.connectionsOk} of {engine.connectionsTotal} connection
              {engine.connectionsTotal === 1 ? "" : "s"} syncing
            </span>
          </div>
        </div>
      </nav>

      {/* The top of the page leaves room for the bell and the account button, and the bottom for the floating chat. */}
      <div className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${fill ? "" : "pb-24 md:[&>div>:first-child]:pr-[102px] min-[1280px]:[&>div[class*=max-w]>:first-child]:pr-0"}`}>
        {children}
        <ShowTarget />
        <span className={`absolute hidden gap-2.5 print:hidden md:flex print:md:hidden ${fill ? "top-3 right-5" : "top-7 right-8"}`}><Bell /><UserMenu /></span>
      </div>
    </div>
  );
}

function NavLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`rounded-[8px] px-2.5 py-2.5 text-[13px] ${
        active ? "bg-card-raised font-semibold text-ink" : "text-muted hover:bg-card hover:text-ink"
      }`}
    >
      {label}
    </Link>
  );
}
