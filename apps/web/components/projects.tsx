"use client";

/** The Projects page: every project, and the card Home shows the active ones with. */

import Link from "next/link";
import { useState } from "react";
import { filterProjects, type OwnerFilter, type ProjectCard } from "@koliseum/core";
import { HealthDot, QUIET, sinceWords, SOLID } from "./bits.tsx";
import { ProjectControls } from "./project-controls.tsx";

export function Projects({ cards, now }: { cards: ProjectCard[]; now: string }) {
  const [owner, setOwner] = useState<OwnerFilter>("all");
  const [client, setClient] = useState<string | null>(null);
  const clients = [...new Set(cards.flatMap((c) => c.project.clientName ?? []))].sort();
  const [managing, setManaging] = useState(false);
  const matching = filterProjects(cards, owner, client);
  const visible = matching.filter((c) => !c.project.hidden);
  const hidden = matching.filter((c) => c.project.hidden);
  return (
    <div className="flex min-h-screen flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Projects</h1>
        {cards.length > 0 ? (
          <button type="button" aria-pressed={managing} onClick={() => setManaging(!managing)} className={`${QUIET} ml-auto`}>
            {managing ? "Done" : "Hide or delete"}
          </button>
        ) : null}
        <Link href="/projects/new" className={`${SOLID} ${cards.length > 0 ? "" : "ml-auto"} text-ground hover:bg-accent-bright hover:text-ground`}>New project</Link>
      </header>
      <Filters owner={owner} onOwner={setOwner} client={client} onClient={setClient} clients={clients} />
      {managing && matching.length > 0 ? <Manage cards={[...visible, ...hidden]} /> : visible.length > 0 ? <ProjectCards cards={visible} at={new Date(now)} /> : (
        <p className="m-0 text-[13px] text-muted">
          {cards.length === 0 ? "No projects yet." : matching.length === 0 ? "No projects match this filter." : "All of these are hidden."}
        </p>
      )}
      {!managing && hidden.length > 0 ? (
        <p className="m-0 text-[13px] text-muted">
          {hidden.length} hidden. <button type="button" onClick={() => setManaging(true)} className="bg-transparent p-0 text-accent hover:text-accent-bright">See hidden projects</button>
        </p>
      ) : null}
    </div>
  );
}

/** Every project with its buttons, the hidden ones last. */
function Manage({ cards }: { cards: ProjectCard[] }) {
  return (
    <ul aria-label="Hide or delete projects" className="m-0 flex list-none flex-col gap-2 p-0">
      {cards.map(({ project }) => (
        <li key={project.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] border border-line bg-card px-4 py-3">
          <Link href={`/projects/${project.id}`} className={`min-w-0 [overflow-wrap:anywhere] font-semibold ${project.hidden ? "text-muted" : "text-ink"}`}>{project.name}</Link>
          {project.hidden ? <span className="rounded-[6px] border border-line px-2 py-0.5 text-[12px] text-muted">Hidden</span> : null}
          <div className="ml-auto"><ProjectControls id={project.id} name={project.name} hidden={project.hidden ?? false} /></div>
        </li>
      ))}
    </ul>
  );
}

export function ProjectCards({ cards, at, pearl = false }: { cards: ProjectCard[]; at: Date; pearl?: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => (
        <Link
          key={card.project.id}
          href={`/projects/${card.project.id}`}
          className={`${pearl ? "pearl " : ""}flex flex-col gap-1.5 rounded-[12px] border bg-card p-3.5 text-ink hover:border-line-strong ${
            card.project.health === "failing"
              ? "border-bad-line"
              : card.project.health === "warning"
                ? "border-warn-line"
                : "border-line"
          }`}
        >
          <span className="flex items-center justify-between gap-2">
            <span className="font-semibold">{card.project.name}</span>
            <HealthDot health={card.project.health} />
          </span>
          {card.project.healthReason ? (
            <span className="text-[12px] text-muted">{card.project.healthReason}</span>
          ) : null}
          <span className="text-[12px] text-muted">
            {card.lastDeployAt
              ? `Deployed ${sinceWords(card.lastDeployAt, at)}`
              : "No deploy seen"}
            {" · "}
            {card.openPullRequests} PR{card.openPullRequests === 1 ? "" : "s"} open
            {card.pullRequestCountIsApproximate ? "*" : ""}
            {" · "}
            {card.resourceCount} resource{card.resourceCount === 1 ? "" : "s"}
          </span>
        </Link>
      ))}
    </div>
  );
}

function Filters({ owner, onOwner, client, onClient, clients }: {
  owner: OwnerFilter;
  onOwner: (v: OwnerFilter) => void;
  client: string | null;
  onClient: (v: string | null) => void;
  clients: string[];
}) {
  const options: [OwnerFilter, string][] = [
    ["all", "All"], ["mine", "Mine"], ["clients", "Clients"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter projects" className="flex gap-1 rounded-[10px] border border-line p-1">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={owner === value}
            onClick={() => { onOwner(value); if (value !== "clients") onClient(null); }}
            className={`rounded-[7px] px-3 py-1.5 text-[12px] ${
              owner === value ? "bg-card-raised font-semibold text-ink" : "bg-transparent text-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {clients.length > 0 ? (
        <>
          <label htmlFor="client" className="sr-only">Client</label>
          <select
            id="client"
            value={client ?? ""}
            onChange={(e) => onClient(e.target.value === "" ? null : e.target.value)}
            className="rounded-[10px] border border-line-strong bg-field px-2.5 py-2 text-[12px] text-ink"
          >
            <option value="">All clients</option>
            {clients.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </>
      ) : null}
    </div>
  );
}
