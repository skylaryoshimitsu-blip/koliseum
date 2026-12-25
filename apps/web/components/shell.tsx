"use client";

/**
 * The app frame: the left navigation rail from the Home mockup, plus the main
 * content area. Home and the project page both render inside it so the rail is
 * always present. On a phone the rail folds into one Menu button.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import type { Health } from "@koliseum/core";
import { FIELD, HEALTH_LABEL } from "./bits.tsx";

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

  return (
    <div className={`flex flex-col md:flex-row ${fill ? "h-dvh" : "min-h-screen"}`}>
      <nav
        aria-label="Main"
        className="flex max-h-dvh flex-none flex-col overflow-y-auto border-b border-line bg-panel px-3.5 py-3 md:sticky md:top-0 md:h-dvh md:w-[230px] md:border-r md:border-b-0 md:py-5"
      >
        <div className="flex items-center gap-2.5 px-2 md:pt-1 md:pb-4.5">
          <span
            className="flex size-7 items-center justify-center rounded-[7px] bg-accent"
            aria-hidden="true"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0f1115" strokeWidth="2.4">
              <path d="M4 12h4l3-7 3 14 3-7h3" />
            </svg>
          </span>
          <span className="text-[15px] font-bold">Koliseum</span>
          <button
            type="button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}
            className="ml-auto rounded-[8px] border border-line-strong bg-transparent px-3.5 py-2 text-[13px] text-ink md:hidden"
          >
            {open ? "Close" : "Menu"}
          </button>
        </div>

        {/* Any link closes it again, also one to the page already open. */}
        <div
          id="menu" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) setOpen(false); }}
          className={`${open ? "flex" : "hidden"} flex-col gap-1 pt-3 md:flex md:flex-1 md:pt-0`}
        >
          <NavLink href="/" label="Home" active={onHome} />
          <NavLink href="/projects" label="Projects" active={pathname === "/projects" || pathname.startsWith("/projects/")} />
          <NavLink href="/chat" label="Chat" active={pathname === "/chat" || pathname.startsWith("/chat/")} />
          <NavLink href="/inbox" label="Inbox" active={pathname === "/inbox"} />
          <NavLink href="/agents" label="Agents" active={pathname === "/agents"} />
          <NavLink href="/automations" label="Automations" active={pathname === "/automations"} />
          <NavLink href="/settings" label="Settings" active={pathname === "/settings"} />

          {projects.length > 0 ? (
            <select
              aria-label="Jump to project" value={current}
              onChange={(e) => { setOpen(false); router.push(`/projects/${e.target.value}`); }}
              className={`${FIELD} my-3 w-full min-w-0 text-[13px]`}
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

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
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
