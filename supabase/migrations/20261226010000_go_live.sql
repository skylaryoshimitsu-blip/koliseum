-- Hand-offs, Step 2: the Go live button.
--
-- One tap on a task's page runs its SQL, merges its code and waits for the deploy, now
-- or at a time the owner picks. The tap is stored here with exactly what was on the
-- page: the commit, and every SQL file's name, fingerprint and turn. The go-live
-- function carries it out with the service key, but can only take from here what the
-- owner put here. Only the owner, with the second factor, can.

create table public.go_lives (
  id          uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals (id) on delete cascade,
  url         text not null,
  repo        text not null,
  number      int  not null,
  head_sha    text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  -- Null when there is no SQL to run.
  database_id text check (database_id ~ '^[a-z]{20}$'),
  -- In order: [{ name, sha, when: before | after }], before or after the merge.
  files       jsonb not null,
  run_at      timestamptz not null default now(),
  state       text not null default 'scheduled' check (state in ('scheduled', 'running', 'live', 'stopped', 'cancelled')),
  step        text not null default 'before' check (step in ('before', 'merge', 'deploy', 'after')),
  step_at     timestamptz,
  error       text,
  live_url    text,
  -- The task an agent was given to fix it, once its code was merged.
  fix_id      uuid references public.approvals (id) on delete set null,
  -- While it runs, nothing else picks it up before this.
  held_until  timestamptz,
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  check (files = '[]' or database_id is not null)
);
create index go_lives_approval_idx on public.go_lives (approval_id);
create index go_lives_fix_idx on public.go_lives (fix_id);
create unique index go_lives_once_idx on public.go_lives (url) where state in ('scheduled', 'running');
alter table public.go_lives enable row level security;
create policy owner_read on public.go_lives for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.go_lives from anon, authenticated;
grant select on public.go_lives to authenticated;

alter table public.database_changes add column go_live_id uuid references public.go_lives (id) on delete set null;
create index database_changes_go_live_idx on public.database_changes (go_live_id);

-- The project's database: which one, and the name of the key that may change it. A
-- database Koliseum made is in the account Vercel made; any other goes by its connection.
create function private.project_database(repo text) returns jsonb
language sql stable set search_path = '' as $$
  with found as (
    select d.external_id as id, d.name, n.id is not null as made, c.secret_name
      from public.resources g
      join public.projects p on p.id = g.project_id and p.kind <> 'client'
      join public.resources d on d.project_id = p.id and d.provider = 'supabase' and not d.archived
      join public.connections c on c.id = d.connection_id
      left join public.new_projects n on n.database_id = d.external_id and n.state = 'created'
     where g.provider = 'github' and g.name = project_database.repo and not g.archived)
  select case
    when count(*) = 0 then jsonb_build_object('problem', 'Koliseum knows no database for this project.')
    when count(*) > 1 then jsonb_build_object('problem', 'This project has more than one database, so Koliseum cannot tell which one to change.')
    when min(id) = 'zhdkftiljrajirtqcshi' then jsonb_build_object('problem', 'This SQL is for Koliseum''s own database, which Koliseum never changes itself.')
    else jsonb_build_object('id', min(id), 'name', min(name), 'key', case when bool_or(made) then 'SB_TOKEN_APPLY' else min(secret_name) || '_APPLY' end)
  end from found;
$$;

-- For the task's page: the pull request, the database, what ran there, and the last tap.
create function public.task_go_live(approval uuid, url text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  pull jsonb := public.task_pull(task_go_live.approval, task_go_live.url); -- checks the owner
  db   jsonb;
begin
  if (pull ->> 'client')::boolean then raise exception 'Go live is only for your own projects.'; end if;
  db := private.project_database(pull ->> 'repo');
  return pull || jsonb_build_object(
    'database', db,
    'applied', coalesce((select jsonb_agg(jsonb_build_object('name', c.name, 'sha', c.file_sha))
                           from public.database_changes c where c.database_id = db ->> 'id' and c.state = 'applied'), '[]'),
    'run', (
      select to_jsonb(g) - 'held_until' || jsonb_build_object('changes', coalesce((
               select jsonb_object_agg(c.name, c.state order by c.created_at) from public.database_changes c where c.go_live_id = g.id), '{}'))
        from public.go_lives g where g.url = task_go_live.url and g.state <> 'cancelled'
       order by g.created_at desc limit 1));
end $$;

-- Hands one that is due to the function.
create function private.send_go_live(go_live uuid) returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/go-live',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'engine_tick_secret')),
    body := jsonb_build_object('go_live', send_go_live.go_live),
    timeout_milliseconds := 30000);
$$;

-- The tap.
create function public.begin_go_live(approval uuid, url text, sha text, files jsonb, at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  pull jsonb := public.task_go_live(begin_go_live.approval, begin_go_live.url); -- checks the owner
  sql  jsonb := coalesce(begin_go_live.files, '[]');
  made uuid;
begin
  if private.agent_busy(begin_go_live.approval) then
    raise exception 'An agent is still working on this. Wait for it to finish, or stop it.';
  end if;
  if jsonb_typeof(sql) <> 'array' or exists (
    select 1 from jsonb_array_elements(sql) f
     where (f ->> 'when' in ('before', 'after') and f ->> 'sha' ~ '^[0-9a-f]{40}$' and length(f ->> 'name') between 1 and 200) is not true)
  then raise exception 'That did not go through. Look at it again.'; end if;
  if sql <> '[]' and pull -> 'database' ->> 'id' is null then raise exception '%', pull -> 'database' ->> 'problem'; end if;
  if begin_go_live.at < now() - interval '1 minute' then raise exception 'That time has passed. Pick a later one.'; end if;
  if begin_go_live.at > now() + interval '60 days' then raise exception 'Pick a time in the next 60 days.'; end if;
  begin
    insert into public.go_lives (approval_id, url, repo, number, head_sha, database_id, files, run_at)
    values (begin_go_live.approval, begin_go_live.url, pull ->> 'repo', (pull ->> 'number')::int, begin_go_live.sha,
            case when sql <> '[]' then pull -> 'database' ->> 'id' end, sql, coalesce(begin_go_live.at, now()))
    returning id into made;
  exception when unique_violation then
    raise exception 'It is already set to go live.';
  end;
  if begin_go_live.at is null then perform private.send_go_live(made); end if;
  return made;
end $$;

create function public.cancel_go_live(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  update public.go_lives g set state = 'cancelled', finished_at = now() where g.id = cancel_go_live.go_live and g.state = 'scheduled';
  if not found then raise exception 'It has already started.'; end if;
end $$;

create function public.go_live_now(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  update public.go_lives g set run_at = now() where g.id = go_live_now.go_live and g.state = 'scheduled';
  if not found then raise exception 'It is not waiting any more.'; end if;
  perform private.send_go_live(go_live_now.go_live);
end $$;

-- Carries on from the step where it stopped, with the same commit and the same SQL.
create function public.retry_go_live(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  if exists (select 1 from public.database_changes c
              where c.go_live_id = retry_go_live.go_live and c.state in ('applying', 'unclear') and c.created_at > now() - interval '3 minutes') then
    raise exception 'The database may still be working on it. Give it three minutes.';
  end if;
  update public.go_lives g set state = 'scheduled', run_at = now(), error = null, finished_at = null, step_at = null, held_until = null
   where g.id = retry_go_live.go_live and g.state = 'stopped' and g.fix_id is null
     and g.id = (select o.id from public.go_lives o where o.url = g.url order by o.created_at desc limit 1);
  if not found then raise exception 'It cannot be tried again. Look at it again.'; end if;
  perform private.send_go_live(retry_go_live.go_live);
end $$;

-- Gives the failure to an agent, and says which task it works on. Until the merge
-- that is this same pull request; after it, a new task, which the tap approves.
create function public.fix_go_live(go_live uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  it    public.go_lives;
  about public.approvals;
  why   text;
  task  uuid;
  gate  uuid;
begin
  perform private.require_owner();
  select * into it from public.go_lives g where g.id = fix_go_live.go_live for update;
  if not found or it.state <> 'stopped' or it.fix_id is not null then raise exception 'There is nothing to fix there any more.'; end if;
  select * into about from public.approvals a where a.id = it.approval_id;
  why := 'Going live stopped. This is what was said:' || E'\n\n' || coalesce(it.error, 'Nothing.') || E'\n\n' ||
    'Find out why and fix it. SQL that already ran is not run again, so never edit those files: ' ||
    coalesce((select string_agg(distinct c.name, ', ') from public.database_changes c where c.go_live_id = it.id and c.state = 'applied'), 'none ran yet') || '.';
  if it.step in ('before', 'merge') then
    perform public.request_changes(it.approval_id, it.url, why);
    return it.approval_id;
  end if;
  why := why || E'\n\n' || 'The code of ' || it.url || ' is already merged. These SQL files are on the main branch and never ran, and will not run from there: ' ||
    coalesce((select string_agg(f ->> 'name', ', ') from jsonb_array_elements(it.files) f
               where not exists (select 1 from public.database_changes c
                                  where c.database_id = it.database_id and c.name = f ->> 'name' and c.state = 'applied')), 'none') ||
    '. Put what is still needed from them in new files with new names, and delete the old ones.' || E'\n\n' ||
    'What the work was, for reference:' || E'\n\n' || coalesce(about.detail, '');
  insert into public.tasks (project_id, title, spec)
  select t.project_id, left('Fix going live: ' || about.title, 200), why from public.tasks t where t.id = about.task_id returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id, decision, decided_from, decided_at)
  values ('spec', left('Fix going live: ' || about.title, 200), why, task, 'approved', 'web', now()) returning id into gate;
  perform public.start_agent(gate);
  update public.go_lives g set fix_id = gate where g.id = it.id;
  return gate;
end $$;

-- For the function ------------------------------------------------------------
-- Takes one that is due, so that nothing else does. One at a time in each repo.
create function public.claim_go_live(go_live uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare it public.go_lives;
begin
  perform pg_advisory_xact_lock(hashtext('go_live'));
  update public.go_lives g
     set state = 'running', held_until = now() + interval '3 minutes', step_at = coalesce(g.step_at, now())
   where g.id = claim_go_live.go_live
     and (g.state = 'scheduled' and g.run_at <= now() or g.state = 'running' and g.held_until < now())
     and not exists (select 1 from public.go_lives o where o.repo = g.repo and o.state = 'running' and o.id <> g.id)
  returning * into it;
  if not found then return null; end if;
  return to_jsonb(it) || jsonb_build_object(
    'busy', private.agent_busy(it.approval_id),
    'key', private.project_database(it.repo) ->> 'key',
    'same_database', it.database_id is null or it.database_id = private.project_database(it.repo) ->> 'id',
    'changes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'state', c.state) order by c.created_at)
                           from public.database_changes c where c.go_live_id = it.id), '[]'));
end $$;

-- How far it is. `again` lets it go, to be picked up that many seconds from now.
create function public.save_go_live(go_live uuid, state text default null, step text default null, error text default null,
                                    live_url text default null, again integer default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.go_lives g
     set state = coalesce(save_go_live.state, g.state),
         step = coalesce(save_go_live.step, g.step),
         step_at = case when save_go_live.step is distinct from g.step and save_go_live.step is not null then now() else g.step_at end,
         error = left(save_go_live.error, 1500),
         live_url = coalesce(save_go_live.live_url, g.live_url),
         finished_at = case when save_go_live.state in ('live', 'stopped') then now() end,
         held_until = now() + case when save_go_live.again is null then interval '3 minutes' else make_interval(secs => save_go_live.again) end
   where g.id = save_go_live.go_live and g.state = 'running';
  if found and save_go_live.state = 'live' then
    update public.tasks t set status = 'done' from public.go_lives g join public.approvals a on a.id = g.approval_id
     where g.id = save_go_live.go_live and t.id = a.task_id and t.status <> 'cancelled';
  end if;
end $$;

-- Records a change before it is sent. Only a file the owner was shown, for its own database.
create function public.begin_go_live_change(go_live uuid, name text, file_sha text, sql text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  insert into public.database_changes (approval_id, go_live_id, database_id, name, file_sha, sql)
  select g.approval_id, g.id, g.database_id, begin_go_live_change.name, begin_go_live_change.file_sha, begin_go_live_change.sql
    from public.go_lives g
   where g.id = begin_go_live_change.go_live and g.state = 'running'
     and exists (select 1 from jsonb_array_elements(g.files) f
                  where f ->> 'name' = begin_go_live_change.name and f ->> 'sha' = begin_go_live_change.file_sha)
  returning id into made;
  if made is null then raise exception 'That file is not part of this.'; end if;
  return made;
end $$;

create function public.begin_go_live_merge(go_live uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  insert into public.merges (approval_id, repo, number, head_sha)
  select g.approval_id, g.repo, g.number, g.head_sha from public.go_lives g
   where g.id = begin_go_live_merge.go_live and g.state = 'running' and g.step = 'merge'
  returning id into made;
  if made is null then raise exception 'That is not being merged.'; end if;
  return made;
end $$;

-- As before, and an unclear one can turn out to have been applied.
create or replace function public.settle_database_change(change uuid, state text, error text default null)
returns void
language sql security definer set search_path = '' as $$
  update public.database_changes c
     set state = settle_database_change.state, error = left(settle_database_change.error, 1000)
   where c.id = settle_database_change.change
     and (c.state = 'applying' or c.state = 'unclear' and settle_database_change.state = 'applied');
$$;

-- Every minute: hands over what is due, and gives up on what has not moved for an hour.
create function private.tick_go_lives() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.go_lives g
     set state = 'stopped', finished_at = now(), error = 'It did not get past this step in an hour.'
   where g.state in ('scheduled', 'running') and greatest(g.run_at, g.step_at) < now() - interval '1 hour'
     and coalesce(g.held_until, now()) <= now();
  perform private.send_go_live(g.id) from public.go_lives g
   where g.state = 'scheduled' and g.run_at <= now() or g.state = 'running' and g.held_until < now();
end $$;
select cron.schedule('go-lives', '* * * * *', 'select private.tick_go_lives()');

create function private.alert_go_live() returns trigger
language plpgsql security definer set search_path = '' as $$
declare about text := (select a.title from public.approvals a where a.id = new.approval_id);
begin
  if new.state = 'live' then
    perform private.add_alert('agents', 'It is live', about, '/tasks/' || new.approval_id || '#pull-request');
  else
    perform private.add_alert('alerts', 'Going live stopped', about || ': ' || coalesce(new.error, ''), '/tasks/' || new.approval_id || '#pull-request');
  end if;
  return null;
end $$;
create trigger go_lives_alert after update of state on public.go_lives
  for each row when (old.state is distinct from new.state and new.state in ('live', 'stopped')) execute function private.alert_go_live();

revoke all on function private.project_database(text), private.send_go_live(uuid), private.tick_go_lives(), private.alert_go_live(),
  public.task_go_live(uuid, text), public.begin_go_live(uuid, text, text, jsonb, timestamptz), public.cancel_go_live(uuid), public.go_live_now(uuid),
  public.retry_go_live(uuid), public.fix_go_live(uuid), public.claim_go_live(uuid), public.save_go_live(uuid, text, text, text, text, integer),
  public.begin_go_live_change(uuid, text, text, text), public.begin_go_live_merge(uuid) from public, anon, authenticated;
grant execute on function public.task_go_live(uuid, text), public.begin_go_live(uuid, text, text, jsonb, timestamptz), public.cancel_go_live(uuid),
  public.go_live_now(uuid), public.retry_go_live(uuid), public.fix_go_live(uuid) to authenticated;
grant execute on function public.claim_go_live(uuid), public.save_go_live(uuid, text, text, text, text, integer),
  public.begin_go_live_change(uuid, text, text, text), public.begin_go_live_merge(uuid) to service_role;
