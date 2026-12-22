-- Phase 2, part 1: runs, tasks, approvals, and the agent-ingest secret.
--
-- Three new core tables from the plan's data model, plus a Vault secret and
-- check function for the agent-ingest Edge Function, mirroring how engine-tick
-- authenticates. Reads are owner-only; writes come from the ingest function
-- (service role, which bypasses RLS). The approve/reject flow is a later task;
-- this lays the tables and the ingest auth.

-- tasks ------------------------------------------------------------------
-- A unit of work. Runs may belong to one, or stand alone (an ad-hoc session).
create table public.tasks (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid references public.projects (id) on delete set null,
  title       text not null,
  spec        text,
  status      text not null default 'open'
              check (status in ('open', 'in_progress', 'blocked', 'done', 'cancelled')),
  priority    text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  assignee    text not null default 'agent' check (assignee in ('agent', 'golden')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- runs -------------------------------------------------------------------
-- One agent-kit session (or, later, an automation execution). project_id is
-- left null on purpose: a run is tied to a project at read time by matching
-- its repo to a resource, so grouping a repo later files its past runs with
-- no backfill.
create table public.runs (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid references public.tasks (id) on delete set null,
  project_id        uuid references public.projects (id) on delete set null,
  kind              text not null default 'agent_session'
                    check (kind in ('agent_session', 'automation')),
  status            text not null default 'running'
                    check (status in ('running', 'succeeded', 'failed', 'cancelled')),
  source            text not null default 'agent-kit',
  -- The agent-kit session, so repeated posts for one session update one row.
  claude_session_id text not null,
  repo              text,
  branch            text,
  head_sha          text,
  commits           integer not null default 0,
  pushes            integer not null default 0,
  prs               jsonb not null default '[]'::jsonb,
  summary           text,
  cost_usd          numeric,
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  created_at        timestamptz not null default now(),
  -- One row per (session, repo): the ingest function upserts on this.
  unique (claude_session_id, repo)
);

create index runs_repo_idx on public.runs (repo);
create index runs_started_idx on public.runs (started_at desc);
create index runs_project_idx on public.runs (project_id);

-- approvals --------------------------------------------------------------
-- A gate waiting on Golden. The decision flow arrives in the next task; the
-- table exists now so runs can reference it.
create table public.approvals (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid references public.runs (id) on delete cascade,
  gate_type    text not null check (gate_type in ('spec', 'prod_merge', 'prod_sql')),
  title        text not null,
  detail       text,
  decision     text not null default 'pending'
               check (decision in ('pending', 'approved', 'rejected')),
  decided_from text check (decided_from in ('web', 'discord')),
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);

create index approvals_pending_idx on public.approvals (decision) where decision = 'pending';

-- updated_at upkeep ------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;
create trigger tasks_touch before update on public.tasks
  for each row execute function public.touch_updated_at();

-- Row-level security -----------------------------------------------------
-- Same as Phase 1: only Golden's signed-in account reads; the ingest function
-- writes with the service role, which bypasses RLS.
alter table public.tasks     enable row level security;
alter table public.runs      enable row level security;
alter table public.approvals enable row level security;

create policy owner_read on public.tasks     for select to authenticated using (private.is_owner());
create policy owner_read on public.runs      for select to authenticated using (private.is_owner());
create policy owner_read on public.approvals for select to authenticated using (private.is_owner());

-- Live updates for the dashboard.
alter publication supabase_realtime add table public.runs, public.approvals;

-- agent-ingest auth ------------------------------------------------------
-- A 256-bit secret the agent-ingest function checks, held in Vault and compared
-- inside the database, never returned to any caller. Same shape as engine-tick.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'agent_ingest_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'agent_ingest_secret',
      'Shared secret agent-kit presents to the agent-ingest function'
    );
  end if;
end $$;

create or replace function public.agent_ingest_secret_matches(candidate text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored text;
begin
  if candidate is null or length(candidate) = 0 then
    return false;
  end if;
  select s.decrypted_secret into stored
  from vault.decrypted_secrets s
  where s.name = 'agent_ingest_secret';
  if stored is null then
    return false;
  end if;
  return stored = candidate;
end;
$$;

revoke all on function public.agent_ingest_secret_matches(text) from public;
revoke all on function public.agent_ingest_secret_matches(text) from anon;
revoke all on function public.agent_ingest_secret_matches(text) from authenticated;
grant execute on function public.agent_ingest_secret_matches(text) to service_role;
