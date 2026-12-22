"use client";

/**
 * Newly discovered resources waiting to be grouped.
 *
 * Every action is available as a button as well as by dragging: dragging is
 * not possible with a keyboard and is awkward on a phone, so it is an
 * accelerator rather than the only route.
 *
 * Writes touch only what row level security allows the owner to change —
 * `projects`, and `resources.project_id` and `resources.hidden`.
 */

import { useState } from "react";
import type { Project, Resource, UnassignedGroup } from "@koliseum/core";
import { createClient } from "@/lib/supabase/client.ts";
import { Panel, PROVIDER_LABEL } from "./bits.tsx";

type Kind = Project["kind"];

export function UnassignedTray({ groups, projects, onChanged, busy }: {
  groups: UnassignedGroup[];
  projects: Project[];
  onChanged: () => void;
  busy: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [creatingFor, setCreatingFor] = useState<Resource | null>(null);
  const count = groups.reduce((n, g) => n + g.resources.length, 0);

  async function assign(resourceId: string, projectId: string) {
    setError(null);
    const supabase = createClient();
    const { error: e } = await supabase
      .from("resources").update({ project_id: projectId }).eq("id", resourceId);
    if (e) setError(e.message); else onChanged();
  }

  async function hide(resourceId: string) {
    setError(null);
    const supabase = createClient();
    const { error: e } = await supabase
      .from("resources").update({ hidden: true }).eq("id", resourceId);
    if (e) setError(e.message); else onChanged();
  }

  return (
    <Panel
      title={`Unassigned · ${count}`}
      tone="warn"
      action={<span className="hidden text-[12px] text-faint sm:inline">drag onto a project, or use the buttons</span>}
    >
      {error ? (
        <p role="alert" className="mb-3 rounded-[8px] border border-bad-line px-3 py-2 text-[12px] text-bad">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-4">
        {groups.map((group) => (
          <div key={group.provider}>
            <h3 className="m-0 mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase">
              {PROVIDER_LABEL[group.provider]} · {group.resources.length}
            </h3>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {group.resources.map((r) => (
                <li
                  key={r.id}
                  draggable
                  onDragStart={(e) => {
                    setDragging(r.id);
                    e.dataTransfer.setData("text/plain", r.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDragging(null)}
                  className={`flex flex-col items-stretch gap-2 rounded-[8px] border border-line bg-card-raised px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center ${
                    dragging === r.id ? "opacity-50" : ""
                  }`}
                >
                  <span className="min-w-0 text-[13px] break-all sm:flex-1 sm:truncate sm:break-normal">
                    {r.url ? (
                      <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>
                    ) : r.name}
                  </span>

                  {projects.length > 0 ? (
                    <>
                      <label htmlFor={`to-${r.id}`} className="sr-only">
                        Add {r.name} to a project
                      </label>
                      <select
                        id={`to-${r.id}`}
                        defaultValue=""
                        disabled={busy}
                        onChange={(e) => {
                          if (e.target.value) void assign(r.id, e.target.value);
                        }}
                        className="rounded-[7px] border border-line-strong bg-field px-2 py-1.5 text-[12px] text-ink"
                      >
                        <option value="">Add to…</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </>
                  ) : null}

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCreatingFor(r)}
                    className="rounded-[7px] border border-line-strong bg-transparent px-2.5 py-1.5 text-[12px] text-ink"
                  >
                    New project
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void hide(r.id)}
                    className="rounded-[7px] border border-line-strong bg-transparent px-2.5 py-1.5 text-[12px] text-muted"
                  >
                    Hide
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {projects.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {projects.map((p) => (
            <DropTarget key={p.id} project={p} onDrop={assign} />
          ))}
        </div>
      ) : null}

      {creatingFor ? (
        <NewProjectDialog
          resource={creatingFor}
          onClose={() => setCreatingFor(null)}
          onCreated={() => { setCreatingFor(null); onChanged(); }}
          onError={setError}
        />
      ) : null}
    </Panel>
  );
}

function DropTarget({ project, onDrop }: {
  project: Project;
  onDrop: (resourceId: string, projectId: string) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData("text/plain");
        if (id) onDrop(id, project.id);
      }}
      className={`rounded-[8px] border border-dashed px-3 py-2 text-[12px] ${
        over ? "border-accent text-accent" : "border-line-strong text-muted"
      }`}
    >
      {project.name}
    </div>
  );
}

function NewProjectDialog({ resource, onClose, onCreated, onError }: {
  resource: Resource;
  onClose: () => void;
  onCreated: () => void;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState(resource.name.split("/").pop() ?? resource.name);
  const [kind, setKind] = useState<Kind>("zenyra");
  const [clientName, setClientName] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const supabase = createClient();

    const { data, error } = await supabase
      .from("projects")
      .insert({
        name: name.trim(),
        kind,
        client_name: kind === "client" && clientName.trim() ? clientName.trim() : null,
      })
      .select("id")
      .single();

    if (error || !data) {
      onError(error?.message ?? "Could not create the project.");
      setBusy(false);
      return;
    }

    const { error: assignError } = await supabase
      .from("resources").update({ project_id: data.id }).eq("id", resource.id);
    if (assignError) {
      onError(assignError.message);
      setBusy(false);
      return;
    }
    onCreated();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create a project"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-5"
    >
      <form
        onSubmit={submit}
        className="flex w-full max-w-sm flex-col gap-3 rounded-[14px] border border-line bg-card p-5"
      >
        <h3 className="m-0 text-[15px] font-semibold">New project</h3>
        <p className="m-0 text-[12px] text-muted">
          {resource.name} will be its first resource.
        </p>

        <label htmlFor="np-name" className="text-[12px] text-muted">Name</label>
        <input
          id="np-name" required value={name} onChange={(e) => setName(e.target.value)}
          className="rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[13px] text-ink"
        />

        <label htmlFor="np-kind" className="text-[12px] text-muted">Kind</label>
        <select
          id="np-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}
          className="rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[13px] text-ink"
        >
          <option value="zenyra">Zenyra</option>
          <option value="client">Client</option>
          <option value="personal">Personal</option>
        </select>

        {kind === "client" ? (
          <>
            <label htmlFor="np-client" className="text-[12px] text-muted">Client name</label>
            <input
              id="np-client" value={clientName} onChange={(e) => setClientName(e.target.value)}
              className="rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[13px] text-ink"
            />
          </>
        ) : null}

        <div className="mt-1 flex gap-2">
          <button
            type="submit" disabled={busy || name.trim().length === 0}
            className="flex-1 rounded-[8px] bg-accent px-3 py-2.5 text-[13px] font-semibold text-ground disabled:opacity-60"
          >
            {busy ? "Creating…" : "Create"}
          </button>
          <button
            type="button" onClick={onClose}
            className="rounded-[8px] border border-line-strong bg-transparent px-3 py-2.5 text-[13px] text-ink"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
