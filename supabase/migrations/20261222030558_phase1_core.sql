-- Koliseum Phase 1 core tables
-- Six tables: connections, resources, projects, events, sync_state, settings.
-- Secrets are never stored here: connections.secret_name points to a Supabase function secret.

-- settings ----------------------------------------------------------------
create table public.settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.settings (key, value) values
  ('engine_host', '"supabase"'::jsonb),
  ('sync_interval_minutes', '5'::jsonb),
  ('quiet_after_days', '90'::jsonb);

-- Owner of this Koliseum install (Golden's auth user id). Set once after first sign-in:
--   insert into public.settings (key, value) values ('owner_user_id', to_jsonb('<auth user uuid>'::text));
create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.settings
    where key = 'owner_user_id'
      and value #>> '{}' = auth.uid()::text
  );
$$;

-- connections -------------------------------------------------------------
create table public.connections (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null check (provider in ('github', 'vercel', 'supabase')),
  label        text not null,
  owner_kind   text not null check (owner_kind in ('own', 'client')),
  client_name  text,
  secret_name  text not null unique,
  status       text not null default 'pending' check (status in ('pending', 'ok', 'failing', 'expired')),
  expires_at   timestamptz,
  last_ok_at   timestamptz,
  created_at   timestamptz not null default now()
);

-- projects ----------------------------------------------------------------
create table public.projects (
  id            uuid primary key default gen_random_uuid(),
  name          text not null unique,
  kind          text not null check (kind in ('zenyra', 'client', 'personal')),
  client_name   text,
  health        text not null default 'healthy' check (health in ('healthy', 'warning', 'failing')),
  health_reason text,
  pinned        boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- resources ---------------------------------------------------------------
create table public.resources (
  id               uuid primary key default gen_random_uuid(),
  connection_id    uuid not null references public.connections (id) on delete cascade,
  provider         text not null check (provider in ('github', 'vercel', 'supabase')),
  external_id      text not null,
  name             text not null,
  url              text,
  project_id       uuid references public.projects (id) on delete set null,
  hidden           boolean not null default false,
  archived         boolean not null default false,
  last_activity_at timestamptz,
  discovered_at    timestamptz not null default now(),
  unique (connection_id, external_id)
);

create index resources_project_idx on public.resources (project_id);

-- events ------------------------------------------------------------------
create table public.events (
  id          uuid primary key default gen_random_uuid(),
  resource_id uuid references public.resources (id) on delete cascade,
  project_id  uuid references public.projects (id) on delete set null,
  source      text not null check (source in ('github', 'vercel', 'supabase', 'engine')),
  type        text not null,
  severity    text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  title       text not null,
  url         text,
  payload     jsonb not null default '{}'::jsonb,
  external_id text not null,
  occurred_at timestamptz not null,
  created_at  timestamptz not null default now(),
  unique (source, external_id)
);

create index events_occurred_idx on public.events (occurred_at desc);
create index events_project_idx on public.events (project_id, occurred_at desc);

-- sync_state --------------------------------------------------------------
create table public.sync_state (
  connection_id  uuid primary key references public.connections (id) on delete cascade,
  last_synced_at timestamptz,
  last_error     text,
  cursor         jsonb not null default '{}'::jsonb
);

-- Row-level security ------------------------------------------------------
-- The engine uses the service role key, which bypasses RLS and does all writes.
-- Golden's signed-in account can read everything and edit only project groupings.

alter table public.settings    enable row level security;
alter table public.connections enable row level security;
alter table public.projects    enable row level security;
alter table public.resources   enable row level security;
alter table public.events      enable row level security;
alter table public.sync_state  enable row level security;

create policy owner_read on public.settings    for select to authenticated using (public.is_owner());
create policy owner_read on public.connections for select to authenticated using (public.is_owner());
create policy owner_read on public.projects    for select to authenticated using (public.is_owner());
create policy owner_read on public.resources   for select to authenticated using (public.is_owner());
create policy owner_read on public.events      for select to authenticated using (public.is_owner());
create policy owner_read on public.sync_state  for select to authenticated using (public.is_owner());

-- Groupings: Golden can create, rename, pin and delete projects...
create policy owner_write on public.projects for insert to authenticated with check (public.is_owner());
create policy owner_update on public.projects for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_delete on public.projects for delete to authenticated using (public.is_owner());

-- ...and assign or hide resources (only those two columns).
create policy owner_group on public.resources for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke update on public.resources from authenticated;
grant update (project_id, hidden) on public.resources to authenticated;

-- Live updates for the Home screen
alter publication supabase_realtime add table public.events, public.projects;
