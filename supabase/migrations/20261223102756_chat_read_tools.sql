-- Phase 4.5, Step 1: chat can look things up.
--
-- Everything here only reads. The chat_read functions run as the caller, so row
-- level security decides what they can see, and each one also asks for the
-- owner with the second factor. For a client's project they return status,
-- titles and links, never a failure's reason, a log, a spec or a summary; that
-- rule is kept here, not in the code that calls them.

-- What each reply looked up: [{tool, args, label, ok, at}].
alter table public.messages add column lookups jsonb not null default '[]'::jsonb;

-- What a model may use in chat. New models start with reading only; a local
-- model that cannot use tools is set to none.
alter table public.chat_models add column tools text not null default 'read' check (tools in ('none', 'read'));

-- Helpers ------------------------------------------------------------------
create function private.require_owner()
returns void
language plpgsql stable set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
end $$;

-- A project by name, however its capitals and punctuation are written. Null in, null out.
create function private.find_project(name text)
returns uuid
language plpgsql stable set search_path = '' as $$
declare
  found_id uuid;
begin
  if find_project.name is null then return null; end if;
  select p.id into found_id from public.projects p
   where regexp_replace(lower(p.name), '[^a-z0-9]', '', 'g') = regexp_replace(lower(find_project.name), '[^a-z0-9]', '', 'g')
   limit 1;
  if found_id is null then
    raise exception 'There is no project with that name. The projects are: %.',
      (select string_agg(p.name, ', ' order by p.name) from public.projects p);
  end if;
  return found_id;
end $$;

-- An event's title. A failed deploy's can quote the error, so a client's stops
-- at "failed". Something in no project is treated as a client's.
create function private.shown_title(kind text, type text, title text)
returns text
language sql immutable set search_path = '' as $$
  select case when coalesce(kind, 'client') = 'client' and type = 'deployment.error'
              then split_part(title, ' failed: ', 1) || ' failed' else title end;
$$;

-- Why a project has its status. A client's stops before the detail: "Latest
-- deploy failed", "7 database warnings".
create function private.shown_reason(kind text, reason text)
returns text
language sql immutable set search_path = '' as $$
  select case when coalesce(kind, 'client') = 'client'
              then regexp_replace(reason, '(: |, including ).*$', '') else reason end;
$$;

create function private.manila(at timestamptz)
returns text
language sql stable set search_path = '' as $$
  select to_char(at at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI');
$$;

-- Project context ----------------------------------------------------------
-- As before, with two changes: a client's status no longer carries the failure's
-- detail, and it runs as the caller, so chat_read_project below can use it too.
create or replace function private.project_context(project uuid)
returns text
language sql stable security invoker set search_path = '' as $$
  with p as (
    select * from public.projects where id = project_context.project
  ), lines (part, at, line) as (
    select 1, null::timestamptz, format('Project: %s%s', p.name, case when p.kind = 'client' then ' (client project)' else '' end) from p
    union all
    select 2, null, format('Status: %s%s', p.health, coalesce('. ' || private.shown_reason(p.kind, p.health_reason), '')) from p
    union all
    select 3, null, format('Link: %s %s%s', r.provider, r.name, coalesce(' ' || r.url, ''))
      from public.resources r join p on p.id = r.project_id
     where not r.archived and not r.hidden
    union all
    (select 4, e.occurred_at, format('%s: %s%s', to_char(e.occurred_at at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI'),
            private.shown_title(p.kind, e.type, e.title),
            coalesce(' ' || e.url, ''))
       from public.events e
       join public.resources r on r.id = e.resource_id and not r.archived and not r.hidden
       join p on p.id = r.project_id
      where e.type !~ '^(advisor|ci)\.' and e.type <> 'deployment.building'
      order by e.occurred_at desc limit 25)
    union all
    (select 5, null, format('%s: %s', w.severity, w.title)
       from public.database_warnings w
       join public.resources r on r.id = w.resource_id and not r.archived and not r.hidden
       join p on p.id = r.project_id and p.kind <> 'client'
      group by w.severity, w.title order by w.severity, w.title limit 20)
    union all
    (select 6, null, format('%s: %s', t.status, t.title)
       from public.tasks t join p on p.id = t.project_id and p.kind <> 'client'
      where t.status not in ('done', 'cancelled') order by t.created_at desc limit 20)
    union all
    (select 7, n.started_at, format('%s, %s: %s', to_char(n.started_at at time zone 'Asia/Manila', 'YYYY-MM-DD'), n.status, left(n.summary, 500))
       from public.runs n
       join public.resources r on r.provider = 'github' and r.name = n.repo and not r.archived and not r.hidden
       join p on p.id = r.project_id and p.kind <> 'client'
      where n.kind = 'agent_session' and n.summary is not null
      order by n.started_at desc limit 5)
  ), parts as (
    select part, string_agg(line, E'\n' order by at desc nulls last, line) as body from lines group by part
  )
  select string_agg(case part
           when 4 then E'\nRecent activity, Manila time:\n'
           when 5 then E'\nOpen database warnings:\n'
           when 6 then E'\nOpen tasks:\n'
           when 7 then E'\nRecent agent sessions:\n'
           else '' end || body, E'\n' order by part)
    from parts;
$$;
grant execute on function private.project_context(uuid) to authenticated;

-- Reads --------------------------------------------------------------------
create function public.chat_read_projects()
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select jsonb_build_object(
    'projects', (
      select jsonb_agg(jsonb_build_object(
               'name', p.name, 'client', p.kind = 'client', 'status', p.health,
               'reason', private.shown_reason(p.kind, p.health_reason)) order by p.name)
        from public.projects p),
    'connections', (
      select jsonb_agg(jsonb_build_object(
               'name', c.label, 'provider', c.provider, 'status', c.status,
               'last_synced', private.manila(s.last_synced_at), 'last_error', left(s.last_error, 300)) order by c.label)
        from public.connections c left join public.sync_state s on s.connection_id = c.id),
    'approvals_waiting', (select count(*) from public.approvals a where a.decision = 'pending'));
$$;

create function public.chat_read_project(project text)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select to_jsonb(private.project_context(private.find_project(chat_read_project.project)));
$$;

-- kind: deployments, pull_requests, commits or checks; null for all of them,
-- leaving out checks that passed.
create function public.chat_read_activity(
  project text default null, kind text default null, failed_only boolean default false, days integer default 7)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  with wanted as (select private.find_project(chat_read_activity.project) as id), found as (
    select e.id, e.occurred_at, p.name, e.type, private.shown_title(p.kind, e.type, e.title) as title, e.url
      from public.events e
      join public.resources r on r.id = e.resource_id and not r.archived and not r.hidden
      left join public.projects p on p.id = r.project_id
      cross join wanted w
     where (w.id is null or p.id = w.id)
       and e.occurred_at > now() - make_interval(days => least(greatest(chat_read_activity.days, 1), 90))
       and e.type !~ '^advisor\.' and e.type <> 'deployment.building'
       and (not chat_read_activity.failed_only or e.severity = 'critical')
       and case chat_read_activity.kind
             when 'deployments' then e.type like 'deployment.%'
             when 'pull_requests' then e.type like 'pull_request.%'
             when 'commits' then e.type like 'commit.%'
             when 'checks' then e.type like 'ci.%'
             else e.type not like 'ci.%' or e.severity = 'critical' end
     order by e.occurred_at desc limit 41
  ), numbered as (select *, row_number() over (order by occurred_at desc) as n from found)
  select jsonb_build_object(
    'events', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'at', private.manila(occurred_at), 'project', name, 'type', type, 'title', title, 'url', url)
      order by n) filter (where n <= 40), '[]'),
    'more', count(*) > 40)
    from numbered;
$$;

-- Where to read one deployment's build log. Only for your own projects.
create function public.chat_read_deployment(event uuid)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  hit record;
begin
  perform private.require_owner();
  select e.external_id, e.title, e.url, p.name, p.kind, c.secret_name into hit
    from public.events e
    join public.resources r on r.id = e.resource_id and not r.archived and not r.hidden
    join public.connections c on c.id = r.connection_id and c.provider = 'vercel'
    left join public.projects p on p.id = r.project_id
   where e.id = chat_read_deployment.event and e.type like 'deployment.%';
  if not found then
    raise exception 'There is no deployment with that id. Use the id of a deployment from recent activity.';
  end if;
  if coalesce(hit.kind, 'client') = 'client' then
    raise exception 'That deployment is not one of your own projects, so its log stays private. Only its status and link are available: %', coalesce(hit.url, 'no link');
  end if;
  return jsonb_build_object('deployment', split_part(hit.external_id, ':', 3), 'secret_name', hit.secret_name,
                            'project', hit.name, 'title', hit.title, 'url', hit.url);
end $$;

create function public.chat_read_runs(project text default null)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  with wanted as (select private.find_project(chat_read_runs.project) as id)
  select coalesce(jsonb_agg(line order by started_at desc), '[]') from (
    select n.started_at, jsonb_build_object(
             'project', p.name, 'repo', n.repo, 'status', n.status, 'started', private.manila(n.started_at),
             'finished', private.manila(n.finished_at), 'pull_requests', n.prs)
           || case when p.kind <> 'client' then jsonb_build_object(
             'commits', n.commits, 'summary', left(n.summary, 1500), 'cost_usd', n.cost_usd) else '{}' end as line
      from public.runs n
      left join lateral (
        select r.project_id, r.hidden or r.archived as put_away from public.resources r
         where r.provider = 'github' and r.name = n.repo order by 2 limit 1) r on true
      left join public.projects p on p.id = r.project_id
      cross join wanted w
     where n.kind = 'agent_session' and r.put_away is not true and (w.id is null or p.id = w.id)
     order by n.started_at desc limit 15) recent;
$$;

create function public.chat_read_approvals(decided boolean default false)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select coalesce(jsonb_agg(line order by created_at desc), '[]') from (
    select a.created_at, jsonb_build_object(
             'project', p.name, 'type', a.gate_type, 'title', a.title, 'decision', a.decision,
             'asked', private.manila(a.created_at), 'decided', private.manila(a.decided_at))
           || case when p.kind <> 'client' then jsonb_build_object('detail', left(a.detail, 1500)) else '{}' end as line
      from public.approvals a
      left join public.tasks t on t.id = a.task_id
      left join public.runs n on n.id = a.run_id
      left join lateral (
        select r.project_id from public.resources r
         where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
      left join public.projects p on p.id = coalesce(t.project_id, r.project_id)
     where (a.decision = 'pending') <> chat_read_approvals.decided
     order by a.created_at desc limit 20) recent;
$$;

create function public.chat_read_tasks(project text default null, closed boolean default false)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  with wanted as (select private.find_project(chat_read_tasks.project) as id)
  select coalesce(jsonb_agg(line order by created_at desc), '[]') from (
    select t.created_at, jsonb_build_object(
             'project', p.name, 'title', t.title, 'status', t.status, 'created', private.manila(t.created_at))
           || case when p.kind <> 'client' then jsonb_build_object('spec', left(t.spec, 1500)) else '{}' end as line
      from public.tasks t
      left join public.projects p on p.id = t.project_id
      cross join wanted w
     where (w.id is null or p.id = w.id)
       and (t.status in ('done', 'cancelled')) = chat_read_tasks.closed
     order by t.created_at desc limit 20) recent;
$$;

-- A triage run's summary goes on to give the reason, and can be about a
-- client's deploy, so it stops at which deploy it was.
create function public.chat_read_automations()
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', a.name, 'on', a.enabled, 'starts', a.trigger_kind, 'trigger', a.trigger,
           'probation_until', private.manila(a.probation_until), 'runs_finished', s.finished, 'runs_clean', s.clean,
           'recent_runs', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'started', private.manila(n.started_at), 'status', n.status, 'summary',
                      case when a.action = 'deploy.triage' then split_part(n.summary, ': ', 1) else left(n.summary, 300) end)
                    order by n.started_at desc), '[]')
               from (select * from public.runs r where r.automation_id = a.id order by r.started_at desc limit 5) n)
         ) order by a.name), '[]')
    from public.automations a left join public.automation_stats s on s.automation_id = a.id;
$$;

-- What a reply needs before it can look things up: what is left of this month's
-- limit, checked again between lookups, and the project the chat is filed under.
create function public.chat_lookup_start(conversation uuid)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select jsonb_build_object(
    'left_usd', coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'chat_monthly_cap_usd'), 0)
                - (select month_usd from public.chat_spend),
    'project', (select p.name from public.conversations c join public.projects p on p.id = c.project_id
                 where c.id = chat_lookup_start.conversation));
$$;

revoke all on function
  private.require_owner(),
  private.find_project(text),
  private.shown_title(text, text, text),
  private.shown_reason(text, text),
  private.manila(timestamptz),
  public.chat_read_projects(),
  public.chat_read_project(text),
  public.chat_read_activity(text, text, boolean, integer),
  public.chat_read_deployment(uuid),
  public.chat_read_runs(text),
  public.chat_read_approvals(boolean),
  public.chat_read_tasks(text, boolean),
  public.chat_read_automations(),
  public.chat_lookup_start(uuid)
from public, anon;
grant execute on function
  private.require_owner(),
  private.find_project(text),
  private.shown_title(text, text, text),
  private.shown_reason(text, text),
  private.manila(timestamptz),
  public.chat_read_projects(),
  public.chat_read_project(text),
  public.chat_read_activity(text, text, boolean, integer),
  public.chat_read_deployment(uuid),
  public.chat_read_runs(text),
  public.chat_read_approvals(boolean),
  public.chat_read_tasks(text, boolean),
  public.chat_read_automations(),
  public.chat_lookup_start(uuid)
to authenticated;
