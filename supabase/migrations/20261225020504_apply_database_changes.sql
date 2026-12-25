-- Phase 6.5, Step 3: apply a new project's database changes from its task page.
--
-- The database-changes function holds the token. It asks here first, with the caller's
-- own sign-in, so only the owner with the second factor gets through. Which database is
-- decided here, from new_projects: only one that Koliseum made can ever be named.

-- Every change applied from here, with the exact SQL, and how it ended.
create table public.database_changes (
  id          uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals (id) on delete cascade,
  database_id text not null check (database_id ~ '^[a-z]{20}$'),
  -- The migration file: its name without .sql, and git's fingerprint of what it held.
  name        text not null check (length(name) between 1 and 200),
  file_sha    text not null check (file_sha ~ '^[0-9a-f]{40}$'),
  sql         text not null,
  -- unclear: Supabase did not answer, so it may have been applied.
  state       text not null default 'applying' check (state in ('applying', 'applied', 'refused', 'unclear')),
  error       text,
  created_at  timestamptz not null default now()
);
create index database_changes_approval_idx on public.database_changes (approval_id);
-- Nothing is applied twice.
create unique index database_changes_once_idx on public.database_changes (database_id, name) where state = 'applied';
alter table public.database_changes enable row level security;
create policy owner_read on public.database_changes for select to authenticated
  using ((select private.is_owner_verified()));

-- The database of a task's project and what was applied to it from here, or null when
-- Koliseum made none for it.
create function public.task_database(approval uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('repo', n.repo, 'database_id', n.database_id, 'applied', coalesce((
        select jsonb_agg(jsonb_build_object('name', c.name, 'sha', c.file_sha))
          from public.database_changes c where c.database_id = n.database_id and c.state = 'applied'), '[]'))
      from public.approvals a
      join public.tasks t on t.id = a.task_id
      join public.projects p on p.id = t.project_id and p.kind <> 'client'
      join public.new_projects n on n.project_id = p.id and n.state = 'created' and n.database_id is not null
     where a.id = task_database.approval);
end $$;

-- Records a change before it is applied. The lock keeps two taps apart.
create function public.begin_database_change(approval uuid, name text, file_sha text, sql text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  target jsonb := public.task_database(begin_database_change.approval); -- checks the owner
  made   uuid;
begin
  if target is null then raise exception 'Koliseum did not make a database for this project.'; end if;
  perform 1 from public.new_projects n where n.database_id = target ->> 'database_id' for update;
  if exists (
    select 1 from public.database_changes c
     where c.database_id = target ->> 'database_id' and c.state in ('applying', 'unclear')
       and c.created_at > now() - interval '3 minutes')
  then raise exception 'A change is still being applied. Give it three minutes, then look again.'; end if;
  if exists (
    select 1 from public.database_changes c
     where c.database_id = target ->> 'database_id' and c.name = begin_database_change.name and c.state = 'applied')
  then raise exception '% is already applied.', begin_database_change.name; end if;
  insert into public.database_changes (approval_id, database_id, name, file_sha, sql)
  values (begin_database_change.approval, target ->> 'database_id', begin_database_change.name,
          begin_database_change.file_sha, begin_database_change.sql)
  returning id into made;
  return made;
end $$;

-- How it ended.
create function public.settle_database_change(change uuid, state text, error text default null)
returns void
language sql security definer set search_path = '' as $$
  update public.database_changes c
     set state = settle_database_change.state, error = left(settle_database_change.error, 1000)
   where c.id = settle_database_change.change and c.state = 'applying';
$$;

revoke all on public.database_changes from anon, authenticated;
grant select on public.database_changes to authenticated;
revoke all on function public.task_database(uuid), public.begin_database_change(uuid, text, text, text),
                       public.settle_database_change(uuid, text, text) from public, anon, authenticated;
grant execute on function public.task_database(uuid), public.begin_database_change(uuid, text, text, text) to authenticated;
grant execute on function public.settle_database_change(uuid, text, text) to service_role;
