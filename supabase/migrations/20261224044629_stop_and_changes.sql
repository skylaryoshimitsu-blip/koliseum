-- Phase 5, Step 3: stop an agent, or send its pull request back with changes.
--
-- Stopping sets a flag here. Claude Code offers no way to stop a session from
-- outside, so agent-kit's hook asks for the flag after each action and ends the
-- turn when it is set. An action already running finishes first.
--
-- Asking for changes starts a new session, because that is all the start address
-- can do. It is told which pull request to carry on with.

alter table public.agent_starts
  add column stop_requested_at timestamptz,
  add column changes  text check (length(changes) between 1 and 4000),
  add column pull_url text,
  add constraint agent_starts_changes_pull check ((changes is null) = (pull_url is null));

-- As before, plus: stop_requested_at, changes, and the pull request a start carries on with.
create or replace view public.agent_work with (security_invoker = true) as
select s.id, s.approval_id, s.repo, s.state, s.session_id, s.session_url, s.error, s.created_at,
       a.task_id, n.id as run_id, n.summary,
       coalesce(n.prs, '[]') || case
         when s.pull_url is null or n.prs @> jsonb_build_array(jsonb_build_object('url', s.pull_url)) then '[]'
         else jsonb_build_array(jsonb_build_object(
           'url', s.pull_url, 'number', substring(s.pull_url from '[0-9]+$')::int)) end as prs,
       case when s.state in ('refused', 'unclear') then s.state
            when s.state in ('queued', 'starting') then
              case when s.created_at > now() - interval '5 minutes' then 'starting'
                   when s.state = 'queued' then 'refused' else 'unclear' end
            when n.id is not null then n.status
            when s.created_at > now() - interval '30 minutes' then 'started'
            else 'quiet' end as progress,
       s.stop_requested_at, s.changes
  from public.agent_starts s
  join public.approvals a on a.id = s.approval_id
  left join lateral (
    select * from public.runs r where r.cloud_session_id = s.session_id
     order by (r.repo = s.repo) desc, r.started_at desc limit 1) n on true;

-- As before, plus: stop_requested_at and changes, and the pull requests of every
-- agent that worked on the task, not only the latest.
create or replace view public.task_agents with (security_invoker = true) as
select a.id as approval_id, m.conversation_id, t.message_id, a.title, a.detail, p.name as project,
       t.status as task_status,
       coalesce(w.repo, private.agent_repo(t.project_id)) as agent_repo,
       w.progress as agent_progress, w.error as agent_error, w.session_url, w.summary as run_summary,
       (select jsonb_agg(distinct pr) from public.agent_work g
         cross join lateral jsonb_array_elements(g.prs) pr where g.approval_id = a.id) as prs,
       greatest(a.decided_at, w.created_at) as changed_at,
       w.stop_requested_at, w.changes
  from public.approvals a
  join public.tasks t on t.id = a.task_id
  left join public.messages m on m.id = t.message_id
  left join public.projects p on p.id = t.project_id
  left join lateral (
    select * from public.agent_work g where g.approval_id = a.id order by g.created_at desc limit 1) w on true
 where a.gate_type = 'spec' and a.decision = 'approved' and (select private.is_owner_verified());

-- Whether the latest agent on a task is still at it.
create function private.agent_busy(approval uuid)
returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select w.progress in ('starting', 'started', 'running') from public.agent_work w
                    where w.approval_id = agent_busy.approval order by w.created_at desc limit 1), false);
$$;

-- Hands a recorded start to agent-start, which sends it to Claude Code.
create function private.send_agent_start(start uuid)
returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/agent-start',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s
                           where s.name = 'engine_tick_secret')),
    body := jsonb_build_object('start', send_agent_start.start),
    timeout_milliseconds := 55000);
$$;
revoke all on function private.agent_busy(uuid), private.send_agent_start(uuid) from public, anon, authenticated;

-- Stop ---------------------------------------------------------------------
create function public.stop_agent(approval uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if not private.agent_busy(stop_agent.approval) then raise exception 'It is not running any more.'; end if;
  update public.agent_starts s
     set stop_requested_at = coalesce(s.stop_requested_at, now()),
         -- Not sent yet: it never starts.
         state = case s.state when 'queued' then 'refused' else s.state end,
         error = case s.state when 'queued' then 'Stopped before it started.' else s.error end
   where s.id = (select w.id from public.agent_work w
                  where w.approval_id = stop_agent.approval order by w.created_at desc limit 1);
end $$;

-- For the hook, through agent-ingest: whether a cloud session should stop. Null
-- when it was not started from here, so the hook can leave off asking. A stop
-- is never taken back: a stopped session is also sent messages nobody typed.
create function public.agent_should_stop(session text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select s.stop_requested_at is not null from public.agent_starts s
   where s.session_id = agent_should_stop.session order by s.created_at desc limit 1;
$$;

-- Ask for changes ----------------------------------------------------------
create function public.request_changes(approval uuid, url text, changes text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  pull  jsonb := public.task_pull(request_changes.approval, request_changes.url); -- checks the owner too
  wants text  := btrim(request_changes.changes, E' \t\r\n');
  agent uuid;
begin
  if coalesce(wants, '') = '' then raise exception 'Write what should change.'; end if;
  if length(wants) > 4000 then raise exception 'That is over 4,000 characters. Make it shorter.'; end if;
  if exists (select 1 from public.approvals a join public.tasks t on t.id = a.task_id
              where a.id = request_changes.approval and t.status in ('done', 'cancelled')) then
    raise exception 'That task is finished. Make a new task for what is left.';
  end if;
  lock table public.agent_starts in share row exclusive mode;
  if exists (select 1 from public.agent_work w
              where w.repo = pull ->> 'repo' and w.progress in ('starting', 'started', 'running')) then
    raise exception 'An agent started from here is already working in %. Wait for it to finish, or stop it.', pull ->> 'repo';
  end if;
  insert into public.agent_starts (approval_id, repo, changes, pull_url)
  values (request_changes.approval, pull ->> 'repo', wants, request_changes.url) returning id into agent;
  perform private.send_agent_start(agent);
  return agent;
end $$;

-- As before, plus: what to change, and on which pull request.
create or replace function public.claim_agent_start(start uuid)
returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.agent_starts s set state = 'starting'
     where s.id = claim_agent_start.start and s.state = 'queued' and s.created_at > now() - interval '5 minutes'
    returning s.approval_id, s.repo, s.changes, s.pull_url)
  select jsonb_build_object('repo', c.repo, 'title', a.title, 'spec', a.detail, 'changes', c.changes, 'pull_url', c.pull_url)
    from claimed c join public.approvals a on a.id = c.approval_id;
$$;

-- As before, but not while an agent may still push to it.
create or replace function public.begin_merge(approval uuid, url text, sha text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pull jsonb := public.task_pull(begin_merge.approval, begin_merge.url);
  made uuid;
begin
  if private.agent_busy(begin_merge.approval) then
    raise exception 'An agent is still working on this. Wait for it to finish, or stop it.';
  end if;
  insert into public.merges (approval_id, repo, number, head_sha)
  values (begin_merge.approval, pull ->> 'repo', (pull ->> 'number')::int, begin_merge.sha) returning id into made;
  return pull || jsonb_build_object('id', made);
end $$;

revoke all on function public.stop_agent(uuid), public.agent_should_stop(text),
                       public.request_changes(uuid, text, text) from public, anon, authenticated;
grant execute on function public.stop_agent(uuid), public.request_changes(uuid, text, text) to authenticated;
grant execute on function public.agent_should_stop(text) to service_role;
