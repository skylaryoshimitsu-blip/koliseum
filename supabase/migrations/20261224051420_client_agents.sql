-- Phase 5, Step 4: agents on a client's projects.
--
-- They are started, stopped and reviewed like the owner's own, with three
-- differences. Their sessions run through a second scheduled task, in an
-- environment that holds none of the owner's keys. A client's repo has to be on
-- its own list to be worked in, and on another to be merged from here. And chat
-- still learns no more of a client's task than its title, status and links.
--
-- Both lists start empty. They are filled in the database and not here, because
-- this repository is public.
insert into public.settings (key, value) values
  ('client_agent_repos', '[]'),
  ('client_merge_repos', '[]');

-- The repo an agent would work in for a project, or null when it may not. As
-- before, plus: a client's, from the clients' list. Neither list counts for the other.
create or replace function private.agent_repo(project uuid)
returns text
language sql stable set search_path = '' as $$
  select r.name
    from public.projects p
    join public.settings s on s.key = case when p.kind = 'client' then 'client_agent_repos' else 'agent_repos' end
    cross join lateral jsonb_array_elements_text(s.value) with ordinality as allowed (name, n)
    join public.resources r on r.provider = 'github' and r.name = allowed.name and not r.archived and r.project_id = p.id
   where p.id = agent_repo.project
   order by allowed.n limit 1;
$$;

-- As before, plus: whether it is a client's, which decides the scheduled task.
-- When that is not known it counts as a client's, whose task holds no keys.
create or replace function public.claim_agent_start(start uuid)
returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.agent_starts s set state = 'starting'
     where s.id = claim_agent_start.start and s.state = 'queued' and s.created_at > now() - interval '5 minutes'
    returning s.approval_id, s.repo, s.changes, s.pull_url)
  select jsonb_build_object('repo', c.repo, 'title', a.title, 'spec', a.detail, 'changes', c.changes, 'pull_url', c.pull_url,
                            'client', coalesce(p.kind = 'client', true))
    from claimed c
    join public.approvals a on a.id = c.approval_id
    left join public.tasks t on t.id = a.task_id
    left join public.projects p on p.id = t.project_id;
$$;

-- As before, plus: a client's pull request, and whether it may be merged from here.
create or replace function public.task_pull(approval uuid, url text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  part text[] := regexp_match(task_pull.url, '^https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/pull/([0-9]{1,9})$');
  whose text;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if part is null or not exists (
    select 1 from public.agent_work w
     where w.approval_id = task_pull.approval and w.prs @> jsonb_build_array(jsonb_build_object('url', task_pull.url)))
  then raise exception 'That pull request does not belong to this task.'; end if;
  select p.kind into whose
    from public.resources r
    join public.projects p on p.id = r.project_id
    join public.settings s on s.key = case when p.kind = 'client' then 'client_agent_repos' else 'agent_repos' end
   where r.provider = 'github' and r.name = part[1] and not r.archived and s.value ? part[1]
   -- Should two projects hold it, the client's rules win.
   order by p.kind = 'client' desc limit 1;
  if whose is null then raise exception 'Koliseum does not work in %. Use GitHub for this one.', part[1]; end if;
  return jsonb_build_object(
    'repo', part[1], 'number', part[2]::int, 'client', whose = 'client',
    'merges', whose <> 'client' or exists (
      select 1 from public.settings s where s.key = 'client_merge_repos' and s.value ? part[1]));
end $$;

-- As before, but a client's repo only when it is on the list for merging.
create or replace function public.begin_merge(approval uuid, url text, sha text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pull jsonb := public.task_pull(begin_merge.approval, begin_merge.url);
  made uuid;
begin
  if not (pull ->> 'merges')::boolean then
    raise exception 'The client''s team merges in %. Use GitHub for this one.', pull ->> 'repo';
  end if;
  if private.agent_busy(begin_merge.approval) then
    raise exception 'An agent is still working on this. Wait for it to finish, or stop it.';
  end if;
  insert into public.merges (approval_id, repo, number, head_sha)
  values (begin_merge.approval, pull ->> 'repo', (pull ->> 'number')::int, begin_merge.sha) returning id into made;
  return pull || jsonb_build_object('id', made);
end $$;

-- For agent-ingest: the repo a cloud session was started to work in, and whether
-- its run there has work on it yet. Null when it was not started from here. Every
-- such session begins in agent-kit, which would otherwise show as a second line
-- and keep a client's session out of the client's own report.
create function public.agent_session_repo(cloud text, session text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('repo', s.repo, 'worked', exists (
           select 1 from public.runs r
            where r.claude_session_id = agent_session_repo.session and r.repo = s.repo
              and (r.commits > 0 or r.pushes > 0 or r.prs <> '[]')))
    from public.agent_starts s
   where s.session_id = agent_session_repo.cloud order by s.created_at desc limit 1;
$$;
revoke all on function public.agent_session_repo(text, text) from public, anon, authenticated;
grant execute on function public.agent_session_repo(text, text) to service_role;

-- As before, plus: whether it is a client's.
create or replace view public.task_agents with (security_invoker = true) as
select a.id as approval_id, m.conversation_id, t.message_id, a.title, a.detail, p.name as project,
       t.status as task_status,
       coalesce(w.repo, private.agent_repo(t.project_id)) as agent_repo,
       w.progress as agent_progress, w.error as agent_error, w.session_url, w.summary as run_summary,
       (select jsonb_agg(distinct pr) from public.agent_work g
         cross join lateral jsonb_array_elements(g.prs) pr where g.approval_id = a.id) as prs,
       greatest(a.decided_at, w.created_at) as changed_at,
       w.stop_requested_at, w.changes, p.kind = 'client' as client
  from public.approvals a
  join public.tasks t on t.id = a.task_id
  left join public.messages m on m.id = t.message_id
  left join public.projects p on p.id = t.project_id
  left join lateral (
    select * from public.agent_work g where g.approval_id = a.id order by g.created_at desc limit 1) w on true
 where a.gate_type = 'spec' and a.decision = 'approved' and (select private.is_owner_verified());

create or replace view public.chat_cards with (security_invoker = true) as
select c.id, m.conversation_id, c.message_id, c.kind, c.state, c.decision, c.created_at, c.settled_at,
       coalesce(c.title, a.title, u.name) as title,
       coalesce(c.spec, a.detail) as detail,
       coalesce(p.name, n.repo) as project,
       a.gate_type,
       a.decision as approval_decision,
       u.enabled as automation_on,
       u.notify,
       w.status as run_status,
       coalesce(w.summary, g.summary) as run_summary,
       case when c.kind = 'start' then coalesce(g.repo, private.agent_repo(p.id)) end as agent_repo,
       g.progress as agent_progress,
       g.error as agent_error,
       g.session_url,
       g.prs,
       c.approval_id,
       coalesce(p.kind = 'client', false) as client
  from public.chat_actions c
  join public.messages m on m.id = c.message_id
  left join public.approvals a on a.id = c.approval_id
  left join public.tasks t on t.id = a.task_id
  left join public.runs n on n.id = a.run_id
  left join lateral (
    select r.project_id from public.resources r
     where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
  left join public.projects p on p.id = coalesce(c.project_id, t.project_id, r.project_id)
  left join public.automations u on u.id = c.automation_id
  left join public.runs w on w.id = c.run_id
  left join public.agent_work g on g.id = c.start_id;

-- As before, plus, for a client's task: its id, so an agent can be suggested for it,
-- whether its spec is approved, and how the agent is doing. Not the spec, nor what the agent wrote.
create or replace function public.chat_read_tasks(project text default null, closed boolean default false)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  with wanted as (select private.find_project(chat_read_tasks.project) as id)
  select coalesce(jsonb_agg(line order by created_at desc), '[]') from (
    select t.created_at, jsonb_build_object(
             'project', p.name, 'title', t.title, 'status', t.status, 'created', private.manila(t.created_at),
             'id', t.id, 'spec_decision', a.decision, 'agent', g.line)
           || case when p.kind <> 'client' then jsonb_build_object('spec', left(t.spec, 1500)) else '{}' end as line
      from public.tasks t
      left join public.projects p on p.id = t.project_id
      left join public.approvals a on a.task_id = t.id
      left join lateral (
        select jsonb_build_object('progress', w.progress, 'started', private.manila(w.created_at), 'session', w.session_url, 'pull_requests', w.prs)
               || case when p.kind <> 'client' then jsonb_build_object('summary', left(w.summary, 1500), 'error', w.error) else '{}' end as line
          from public.agent_work w where w.task_id = t.id order by w.created_at desc limit 1) g on true
      cross join wanted w
     where (w.id is null or p.id = w.id)
       and (t.status in ('done', 'cancelled')) = chat_read_tasks.closed
     order by t.created_at desc limit 20) recent;
$$;
