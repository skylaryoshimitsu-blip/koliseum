"use client";

/**
 * The app frame: the left navigation rail from the Home mockup, plus the main
 * content area. Home and the project page both render inside it so the rail is
 * always present. On a phone the rail folds into one Menu button.
 *
 * Settings is still to be built, so it is shown but visibly inert.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import type { Health } from "@koliseum/core";
import { HEALTH_COLOUR } from "./bits.tsx";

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
  projects, engine, children,
}: {
  projects: ShellProject[];
  engine: EngineStatus;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const onHome = pathname === "/";
  const onProject = pathname.startsWith("/projects/");
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <nav
        aria-label="Main"
        className="flex flex-col border-b border-line bg-panel px-3.5 py-3 md:w-[230px] md:flex-none md:border-r md:border-b-0 md:py-5"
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

        {projects.length > 0 ? (
          <div className="mb-3.5 flex flex-col gap-1 px-2">
            <span className="text-[11px] uppercase tracking-[0.06em] text-faint">Jump to project</span>
            <div className="flex flex-col">
              {projects.map((p) => (
                <Link
                  key={p.id}
                  href={`/projects/${p.id}`}
                  className={`flex items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-[13px] ${
                    pathname === `/projects/${p.id}`
                      ? "bg-card-raised text-ink"
                      : "text-muted hover:bg-card hover:text-ink"
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span aria-hidden="true" className={HEALTH_COLOUR[p.health]}>●</span>
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        <NavLink href="/" label="Home" active={onHome} />
        <NavLink href="/" label="Projects" active={onProject} />
        <NavLink href="/chat" label="Chat" active={pathname === "/chat" || pathname.startsWith("/chat/")} />
        <NavLink href="/inbox" label="Inbox" active={pathname === "/inbox"} />
        <NavLink href="/agents" label="Agents" active={pathname === "/agents"} />
        <NavLink href="/automations" label="Automations" active={pathname === "/automations"} />

        <span
          aria-disabled="true"
          title="Not built yet"
          className="flex cursor-default items-center justify-between rounded-[8px] px-2.5 py-2.5 text-[13px] text-faint"
        >
          Settings
          <span className="rounded-[6px] border border-line px-1.5 text-[10px] uppercase tracking-[0.04em]">soon</span>
        </span>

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

      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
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
