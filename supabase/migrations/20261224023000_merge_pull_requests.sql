-- Phase 5, Step 2: merge an agent's pull request from its task page.
--
-- The pull-request function holds the token. It asks here first, with the
-- caller's own sign-in, so only the owner with the second factor gets through;
-- no automation, chat reply or agent session has that sign-in. What may be
-- merged is decided here too: a pull request that an agent started from
-- Koliseum reported, in one of the repos agents may work in, never a client's.

-- Every merge asked for here, and how it ended.
create table public.merges (
  id          uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals (id) on delete cascade,
  repo        text not null,
  number      int  not null,
  -- The commit that was shown. GitHub refuses if the branch has moved since.
  head_sha    text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  -- unclear: GitHub did not answer, so it may have merged.
  state       text not null default 'merging' check (state in ('merging', 'merged', 'refused', 'unclear')),
  merge_sha   text,
  error       text,
  created_at  timestamptz not null default now()
);
create index merges_approval_idx on public.merges (approval_id);
alter table public.merges enable row level security;
create policy owner_read on public.merges for select to authenticated
  using ((select private.is_owner_verified()));

-- The repo and number of a task's pull request, or the reason it is not one.
create function public.task_pull(approval uuid, url text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  part text[] := regexp_match(task_pull.url, '^https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/pull/([0-9]{1,9})$');
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if part is null or not exists (
    select 1 from public.agent_work w
     where w.approval_id = task_pull.approval and w.prs @> jsonb_build_array(jsonb_build_object('url', task_pull.url)))
  then raise exception 'That pull request does not belong to this task.'; end if;
  if not exists (
    select 1 from public.settings s
      join public.resources r on r.provider = 'github' and r.name = part[1] and not r.archived
      join public.projects p on p.id = r.project_id and p.kind <> 'client'
     where s.key = 'agent_repos' and s.value ? part[1])
  then raise exception 'Koliseum cannot merge in %. Use GitHub for this one.', part[1]; end if;
  return jsonb_build_object('repo', part[1], 'number', part[2]::int);
end $$;

-- Records a merge before it is asked for.
create function public.begin_merge(approval uuid, url text, sha text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pull jsonb := public.task_pull(begin_merge.approval, begin_merge.url);
  made uuid;
begin
  insert into public.merges (approval_id, repo, number, head_sha)
  values (begin_merge.approval, pull ->> 'repo', (pull ->> 'number')::int, begin_merge.sha) returning id into made;
  return pull || jsonb_build_object('id', made);
end $$;

-- How it ended. A merged pull request finishes its task without waiting for GitHub's webhook.
create function public.settle_merge(merge uuid, state text, merge_sha text default null, error text default null)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.merges m
     set state = settle_merge.state, merge_sha = settle_merge.merge_sha, error = left(settle_merge.error, 500)
   where m.id = settle_merge.merge and m.state = 'merging';
  if found and settle_merge.state = 'merged' then
    update public.tasks t set status = 'done'
      from public.merges m join public.approvals a on a.id = m.approval_id
     where m.id = settle_merge.merge and t.id = a.task_id and t.status <> 'cancelled';
  end if;
end $$;

-- As before, plus: the approval a start card's task page is found by.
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
       c.approval_id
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

revoke all on public.merges from anon, authenticated;
grant select on public.merges to authenticated;
revoke all on function public.task_pull(uuid, text), public.begin_merge(uuid, text, text),
                       public.settle_merge(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.task_pull(uuid, text), public.begin_merge(uuid, text, text) to authenticated;
grant execute on function public.settle_merge(uuid, text, text, text) to service_role;
