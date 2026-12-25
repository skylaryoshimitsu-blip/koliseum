"use client";

/** What the Activity and Agent runs pages share: the project filter, and Back and Next. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { Project } from "@koliseum/core";
import { listHref } from "@/lib/list-href.ts";
import { FIELD, QUIET } from "./bits.tsx";

export function ProjectFilter({ path, filter, projects }: {
  path: string; filter: Record<string, string | null>; projects: Project[];
}) {
  const router = useRouter();
  const [loading, start] = useTransition();
  return (
    <select
      aria-label="Project" value={filter["project"] ?? ""} aria-busy={loading}
      onChange={(e) => { const project = e.target.value || null; start(() => router.push(listHref(path, { ...filter, project }))); }}
      className={`${FIELD} max-w-full min-w-0 ${loading ? "opacity-60" : ""}`}
    >
      <option value="">All projects</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

export function Pages({ path, filter, page, pages }: {
  path: string; filter: Record<string, string | null>; page: number; pages: number;
}) {
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-2">
      {page > 1 ? <Link href={listHref(path, filter, page - 1)} className={QUIET}>Back</Link> : null}
      {page < pages ? <Link href={listHref(path, filter, page + 1)} className={QUIET}>Next</Link> : null}
      <span className="ml-auto text-[12px] text-faint">Page {page} of {pages}</span>
    </nav>
  );
}
