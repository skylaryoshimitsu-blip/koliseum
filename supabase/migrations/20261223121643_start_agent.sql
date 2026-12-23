-- Phase 4.5, Step 4: start an agent on an approved spec, from chat.
--
-- A start is a row here before anything is sent, and agent-start takes nothing
-- but the id of one. So a session only ever gets a spec the owner approved, for
-- one of the owner's own projects. What the session may do there is set by the
-- "Koliseum builder" scheduled task: a branch and a pull request, never a merge.

-- The repos it may work in, first choice first when a project has two. The
-- scheduled task's saved instructions hold the same list; change both together.
insert into public.settings (key, value) values ('agent_repos', '[
  "skylaryoshimitsu-blip/koliseum",
  "skylaryoshimitsu-blip/agent-kit",
  "skylaryoshimitsu-blip/Zenyra-Pipeline",
  "skylaryoshimitsu-blip/Zenyra-landing",
  "skylaryoshimitsu-blip/content-studio-app"]');

-- The cloud session a run belongs to, without its cse_ or session_ prefix:
-- agent-kit and the start of a session each see a different one.
alter table public.runs add column cloud_session_id text;
create index runs_cloud_session_idx on public.runs (cloud_session_id);

create table public.agent_starts (
  id          uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals (id) on delete cascade,
  repo        text not null,
  -- unclear: Claude Code did not answer, so a session may be running.
  state       text not null default 'queued' check (state in ('queued', 'starting', 'started', 'refused', 'unclear')),
  session_id  text,
  session_url text check (session_url like 'https://claude.ai/%'),
  error       text,
  created_at  timestamptz not null default now()
);
create index agent_starts_approval_idx on public.agent_starts (approval_id);
create index agent_starts_session_idx on public.agent_starts (session_id);
alter table public.agent_starts enable row level security;
create policy owner_read on public.agent_starts for select to authenticated
  using ((select private.is_owner_verified()));

-- Each start and how it is going, from the run its session reports.
--   starting, started   on its way, or running but not heard from yet
--   refused, unclear    see error
--   quiet               started, and not heard from in half an hour
--   anything else       the run's own status
create view public.agent_work with (security_invoker = true) as
select s.*, a.task_id, n.id as run_id, n.summary, coalesce(n.prs, '[]') as prs,
       case when s.state in ('refused', 'unclear') then s.state
            when s.state in ('queued', 'starting') then
              case when s.created_at > now() - interval '5 minutes' then 'starting'
                   when s.state = 'queued' then 'refused' else 'unclear' end
            when n.id is not null then n.status
            when s.created_at > now() - interval '30 minutes' then 'started'
            else 'quiet' end as progress
  from public.agent_starts s
  join public.approvals a on a.id = s.approval_id
  -- The run for the task's repo, or until there is one, the session's other run.
  left join lateral (
    select * from public.runs r where r.cloud_session_id = s.session_id
     order by (r.repo = s.repo) desc, r.started_at desc limit 1) n on true;

-- The repo an agent would work in for a project, or null when it may not.
create function private.agent_repo(project uuid)
returns text
language sql stable set search_path = '' as $$
  select r.name
    from public.settings s
    cross join lateral jsonb_array_elements_text(s.value) with ordinality as allowed (name, n)
    join public.resources r on r.provider = 'github' and r.name = allowed.name and not r.archived
    join public.projects p on p.id = r.project_id and p.kind <> 'client'
   where s.key = 'agent_repos' and p.id = agent_repo.project
   order by allowed.n limit 1;
$$;

-- The repo to start an approved spec in, or the reason not to.
create function private.check_agent_start(approval uuid)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  gate   public.approvals;
  task   public.tasks;
  target text;
  latest text;
begin
  select * into gate from public.approvals a where a.id = check_agent_start.approval;
  select * into task from public.tasks t where t.id = gate.task_id;
  if task.id is null or gate.gate_type <> 'spec' then raise exception 'That is not the spec of a task.'; end if;
  if gate.decision <> 'approved' then raise exception 'The spec has to be approved first. It is %.', gate.decision; end if;
  if task.status in ('done', 'cancelled') then raise exception 'That task is already %.', task.status; end if;
  target := private.agent_repo(task.project_id);
  if target is null then
    raise exception 'An agent cannot be started for that project. It works only in: %.',
      (select string_agg(distinct p.name, ', ') from public.projects p where private.agent_repo(p.id) is not null);
  end if;
  select w.progress into latest from public.agent_work w
   where w.approval_id = gate.id order by w.created_at desc limit 1;
  if latest in ('starting', 'started', 'running') then raise exception 'An agent is already working on that task.'; end if;
  if latest = 'succeeded' then
    raise exception 'An agent already finished that task. Make a new task for what is left.';
  end if;
  if exists (select 1 from public.agent_work w where w.repo = target and w.progress in ('starting', 'started', 'running')) then
    raise exception 'An agent started from here is already working in %. Wait for it to finish.', target;
  end if;
  return target;
end $$;

-- Suggesting and confirming ------------------------------------------------
-- A start card points at the approved spec, so it shows what was approved.
alter table public.chat_actions
  drop constraint chat_actions_kind_check,
  add constraint chat_actions_kind_check check (kind in ('task', 'approval', 'automation', 'start')),
  drop constraint chat_actions_check,
  add constraint chat_actions_check check (
    case kind
      when 'task' then title is not null and spec is not null
      when 'approval' then approval_id is not null and decision is not null
      when 'start' then approval_id is not null
      else automation_id is not null end),
  add column start_id uuid references public.agent_starts (id) on delete set null;
create index chat_actions_start_idx on public.chat_actions (start_id);

create function public.chat_suggest_start(message uuid, task uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  gate   public.approvals;
  target text;
begin
  perform private.require_suggesting(chat_suggest_start.message);
  select * into gate from public.approvals a where a.task_id = chat_suggest_start.task;
  if not found then raise exception 'There is no task with that id and a spec to approve. Read the tasks first.'; end if;
  target := private.check_agent_start(gate.id);
  insert into public.chat_actions (message_id, kind, approval_id)
  values (chat_suggest_start.message, 'start', gate.id);
  return jsonb_build_object('card', 'shown under your reply, waiting for Confirm', 'task', gate.title, 'repo', target);
end $$;

-- As before, plus: starts an agent. One at a time, so two cards cannot both start one.
create or replace function public.confirm_chat_action(action uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  card    public.chat_actions;
  started uuid;
  agent   uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  -- Holds the card, so a double tap cannot do it twice.
  select * into card from public.chat_actions c where c.id = confirm_chat_action.action for update;
  if not found then raise exception 'That card no longer exists.'; end if;
  if card.state <> 'suggested' then raise exception 'This card was already %.', card.state; end if;

  if card.kind = 'task' then
    perform public.send_chat_as_spec(card.message_id, card.title, card.spec, card.project_id);
  elsif card.kind = 'approval' then
    if not public.decide_approval(card.approval_id, card.decision, 'web') then
      raise exception 'This approval was already decided somewhere else.';
    end if;
  elsif card.kind = 'start' then
    lock table public.agent_starts in share row exclusive mode;
    insert into public.agent_starts (approval_id, repo)
    values (card.approval_id, private.check_agent_start(card.approval_id)) returning id into agent;
    perform net.http_post(
      url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/agent-start',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s
                             where s.name = 'engine_tick_secret')),
      body := jsonb_build_object('start', agent),
      timeout_milliseconds := 55000
    );
  else
    if exists (select 1 from public.runs r where r.automation_id = card.automation_id and r.status = 'running') then
      raise exception 'It is already running. Try again when it has finished.';
    end if;
    started := public.run_automation(card.automation_id);
  end if;
  update public.chat_actions c set state = 'confirmed', settled_at = now(), run_id = started, start_id = agent
   where c.id = card.id;
end $$;

-- For agent-start ----------------------------------------------------------
-- Hands over one start, once. Null when it was handed over before or is too old.
create function public.claim_agent_start(start uuid)
returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.agent_starts s set state = 'starting'
     where s.id = claim_agent_start.start and s.state = 'queued' and s.created_at > now() - interval '5 minutes'
    returning s.approval_id, s.repo)
  select jsonb_build_object('repo', c.repo, 'title', a.title, 'spec', a.detail)
    from claimed c join public.approvals a on a.id = c.approval_id;
$$;

create function public.settle_agent_start(
  start uuid, state text, session_id text default null, session_url text default null, error text default null)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.agent_starts s
     set state = settle_agent_start.state, error = left(settle_agent_start.error, 500),
         session_id = regexp_replace(settle_agent_start.session_id, '^(cse|session)_', ''),
         session_url = settle_agent_start.session_url
   where s.id = settle_agent_start.start and s.state = 'starting';
  if found and settle_agent_start.state = 'started' then
    update public.tasks t set status = 'in_progress'
      from public.agent_starts s join public.approvals a on a.id = s.approval_id
     where s.id = settle_agent_start.start and t.id = a.task_id and t.status = 'open';
  end if;
end $$;

-- A task an agent worked on is done when its pull request is merged.
create function private.finish_merged_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks t set status = 'done'
    from public.agent_work w
   where w.task_id = t.id and t.status = 'in_progress' and w.prs @> jsonb_build_array(jsonb_build_object('url', new.url));
  return new;
end $$;
create trigger events_finish_task after insert on public.events
  for each row when (new.type = 'pull_request.merged' and new.url is not null)
  execute function private.finish_merged_task();

-- Reads --------------------------------------------------------------------
-- As before, plus: for a start card, the repo and how the agent is doing.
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
       g.prs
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

-- As before, plus: the id suggest_start needs, whether the spec is approved,
-- and how an agent started on it is doing.
create or replace function public.chat_read_tasks(project text default null, closed boolean default false)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  with wanted as (select private.find_project(chat_read_tasks.project) as id)
  select coalesce(jsonb_agg(line order by created_at desc), '[]') from (
    select t.created_at, jsonb_build_object(
             'project', p.name, 'title', t.title, 'status', t.status, 'created', private.manila(t.created_at))
           || case when p.kind <> 'client' then jsonb_build_object(
             'id', t.id, 'spec', left(t.spec, 1500), 'spec_decision', a.decision, 'agent', g.line) else '{}' end as line
      from public.tasks t
      left join public.projects p on p.id = t.project_id
      left join public.approvals a on a.task_id = t.id
      left join lateral (
        select jsonb_build_object('progress', w.progress, 'started', private.manila(w.created_at), 'session', w.session_url,
                                  'summary', left(w.summary, 1500), 'pull_requests', w.prs, 'error', w.error) as line
          from public.agent_work w where w.task_id = t.id order by w.created_at desc limit 1) g on true
      cross join wanted w
     where (w.id is null or p.id = w.id)
       and (t.status in ('done', 'cancelled')) = chat_read_tasks.closed
     order by t.created_at desc limit 20) recent;
$$;

-- As before, but names a start card for what it is.
create or replace function public.chat_lookup_start(conversation uuid)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select jsonb_build_object(
    'left_usd', coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'chat_monthly_cap_usd'), 0)
                - (select month_usd from public.chat_spend),
    'project', (select p.name from public.conversations c join public.projects p on p.id = c.project_id
                 where c.id = chat_lookup_start.conversation),
    'cards', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'suggested', case c.kind when 'automation' then 'run' when 'approval' then c.decision
                                        when 'start' then 'start an agent' else c.kind end,
               'title', c.title, 'state', c.state) order by c.created_at), '[]')
        from (select * from public.chat_cards k where k.conversation_id = chat_lookup_start.conversation
               order by k.created_at desc limit 10) c));
$$;

revoke all on public.agent_starts, public.agent_work from anon, authenticated;
grant select on public.agent_starts, public.agent_work to authenticated;
revoke all on function
  private.agent_repo(uuid),
  private.check_agent_start(uuid),
  private.finish_merged_task(),
  public.chat_suggest_start(uuid, uuid),
  public.claim_agent_start(uuid),
  public.settle_agent_start(uuid, text, text, text, text)
from public, anon, authenticated;
grant execute on function private.agent_repo(uuid), public.chat_suggest_start(uuid, uuid) to authenticated;
grant execute on function
  public.claim_agent_start(uuid),
  public.settle_agent_start(uuid, text, text, text, text)
to service_role;
