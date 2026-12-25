-- Phase 6.5, Step 4: an agent can run with its own model and accounts.
--
-- A session's model, connectors and keys belong to the Claude Code scheduled task it
-- starts from. So each combination is one scheduled task, here called a setup, that the
-- owner makes once. An agent without one uses the task every agent used until now.

create table public.agent_setups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(name) between 1 and 40),
  -- Its address and token are the function secrets AGENT_SETUP_<key>_FIRE_URL and _TOKEN.
  key        text not null unique check (key ~ '^[A-Z0-9]+(_[A-Z0-9]+)*$'),
  created_at timestamptz not null default now()
);
alter table public.agent_setups enable row level security;
create policy owner_read on public.agent_setups for select to authenticated
  using ((select private.is_owner_verified()));

-- One that is in use cannot be removed, so an agent never moves to another by itself.
alter table public.agents add column setup_id uuid references public.agent_setups (id) on delete restrict;
create index agents_setup_idx on public.agents (setup_id);

-- As before, plus the setup.
create or replace view public.agent_list with (security_invoker = true) as
select a.id, a.name, a.job, a.project_id, a.paused, a.created_at, p.name as project,
       (select g.id from public.tasks t join public.approvals g on g.task_id = t.id
         where t.agent_id = a.id and g.decision = 'approved' order by t.created_at desc limit 1) as last_approval_id,
       a.schedule_day, a.schedule_hour, a.next_run_at,
       (select g.id from public.tasks t join public.approvals g on g.task_id = t.id
         where t.agent_id = a.id and g.decision = 'pending' limit 1) as waiting_approval_id,
       a.setup_id, s.name as setup
  from public.agents a
  join public.projects p on p.id = a.project_id
  left join public.agent_setups s on s.id = a.setup_id;

create function public.add_agent_setup(name text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  called text := btrim(add_agent_setup.name, E' \t\r\n');
  code   text := btrim(upper(regexp_replace(called, '[^A-Za-z0-9]+', '_', 'g')), '_');
  made   uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if coalesce(code, '') = '' then raise exception 'Give the setup a name with a letter from A to Z or a number.'; end if;
  if length(called) > 40 then raise exception 'That name is over 40 characters. Make it shorter.'; end if;
  insert into public.agent_setups (name, key) values (called, code) on conflict (key) do nothing returning id into made;
  if made is null then raise exception 'You already have a setup with that name.'; end if;
  return made;
end $$;

create function public.remove_agent_setup(setup uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  used_by text;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select a.name into used_by from public.agents a where a.setup_id = remove_agent_setup.setup order by a.name limit 1;
  if found then raise exception '% runs with this setup. Pick another for it first.', used_by; end if;
  delete from public.agent_setups s where s.id = remove_agent_setup.setup;
end $$;

-- As before, plus the setup.
drop function public.save_agent(text, text, uuid, uuid, integer, integer);
create function public.save_agent(name text, job text, project uuid, agent uuid default null,
                                  day integer default null, hour integer default null, setup uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  called text := btrim(save_agent.name, E' \t\r\n');
  does   text := btrim(save_agent.job, E' \t\r\n');
  saved  uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if coalesce(called, '') = '' or coalesce(does, '') = '' then raise exception 'Give the agent a name and a job.'; end if;
  if length(called) > 80 then raise exception 'That name is over 80 characters. Make it shorter.'; end if;
  if length(does) > 10000 then raise exception 'That job is over 10,000 characters. Make it shorter.'; end if;
  if save_agent.day not between 0 and 6 or save_agent.hour not between 0 and 23
     or (save_agent.day is not null and save_agent.hour is null) then
    raise exception 'Pick a day and an hour.';
  end if;
  if not exists (select 1 from public.agent_projects() p where p.id = save_agent.project) then
    raise exception 'Agents cannot work on that project.';
  end if;
  if save_agent.setup is not null and not exists (select 1 from public.agent_setups s where s.id = save_agent.setup) then
    raise exception 'That setup no longer exists. Pick another.';
  end if;
  if exists (select 1 from public.agents a where lower(a.name) = lower(called) and a.id is distinct from save_agent.agent) then
    raise exception 'You already have an agent called %.', called;
  end if;
  if save_agent.agent is null then
    insert into public.agents (name, job, project_id, schedule_day, schedule_hour, next_run_at, setup_id)
    values (called, does, save_agent.project, save_agent.day, save_agent.hour,
            private.next_agent_time(save_agent.day::smallint, save_agent.hour::smallint, now()), save_agent.setup)
    returning id into saved;
  else
    update public.agents a
       set name = called, job = does, project_id = save_agent.project,
           schedule_day = save_agent.day, schedule_hour = save_agent.hour,
           next_run_at = private.next_agent_time(save_agent.day::smallint, save_agent.hour::smallint, now()),
           setup_id = save_agent.setup
     where a.id = save_agent.agent returning a.id into saved;
    if saved is null then raise exception 'That agent no longer exists.'; end if;
  end if;
  return saved;
end $$;

-- As before, plus the key of the setup of the agent the task came from. Changes asked for
-- on an agent's pull request go the same way.
create or replace function public.claim_agent_start(start uuid)
returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.agent_starts s set state = 'starting'
     where s.id = claim_agent_start.start and s.state = 'queued' and s.created_at > now() - interval '5 minutes'
    returning s.approval_id, s.repo, s.changes, s.pull_url)
  select jsonb_build_object('repo', c.repo, 'title', a.title, 'spec', a.detail, 'changes', c.changes, 'pull_url', c.pull_url,
                            'client', coalesce(p.kind = 'client', true), 'setup', u.key)
    from claimed c
    join public.approvals a on a.id = c.approval_id
    left join public.tasks t on t.id = a.task_id
    left join public.projects p on p.id = t.project_id
    left join public.agents g on g.id = t.agent_id
    left join public.agent_setups u on u.id = g.setup_id;
$$;

revoke all on public.agent_setups from anon, authenticated;
grant select on public.agent_setups to authenticated;
revoke all on function public.add_agent_setup(text), public.remove_agent_setup(uuid),
                       public.save_agent(text, text, uuid, uuid, integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.add_agent_setup(text), public.remove_agent_setup(uuid),
                          public.save_agent(text, text, uuid, uuid, integer, integer, uuid) to authenticated;
