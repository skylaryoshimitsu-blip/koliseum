-- Phase 5, Step 5: approve or reject an agent's lesson on Home.
--
-- A lesson is a pull request on agent-kit that adds one file. Approving merges
-- it, rejecting closes it, and until then no agent follows it. As with a task's
-- merge, the lessons function asks here first, with the caller's own sign-in, so
-- only the owner with the second factor gets through: an agent can suggest a
-- lesson, and cannot approve one.

-- Every decision made here, and how it ended.
create table public.lesson_decisions (
  id         uuid primary key default gen_random_uuid(),
  number     int  not null,
  -- The commit that was shown. GitHub refuses to merge if the branch has moved since.
  head_sha   text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  decision   text not null check (decision in ('approve', 'reject')),
  -- unclear: GitHub did not answer, so it may have gone through.
  state      text not null default 'asking' check (state in ('asking', 'done', 'refused', 'unclear')),
  merge_sha  text,
  error      text,
  created_at timestamptz not null default now()
);
alter table public.lesson_decisions enable row level security;
create policy owner_read on public.lesson_decisions for select to authenticated
  using ((select private.is_owner_verified()));

-- Records a decision before it is carried out.
create function public.begin_lesson(number int, sha text, decision text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  made uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  insert into public.lesson_decisions (number, head_sha, decision)
  values (begin_lesson.number, begin_lesson.sha, begin_lesson.decision) returning id into made;
  return made;
end $$;

create function public.settle_lesson(lesson uuid, state text, merge_sha text default null, error text default null)
returns void
language sql security definer set search_path = '' as $$
  update public.lesson_decisions d
     set state = settle_lesson.state, merge_sha = settle_lesson.merge_sha, error = left(settle_lesson.error, 500)
   where d.id = settle_lesson.lesson and d.state = 'asking';
$$;

-- The work a lesson came from. agent-kit is public, so a lesson there names only a
-- fingerprint of its session: the first 12 characters of the SHA-256 of its cloud id.
create function public.lesson_sources(runs text[])
returns table (run text, project text, title text, approval_id uuid)
language sql stable set search_path = '' as $$
  select private.require_owner();
  with named as (
    select r.cloud_session_id as session, string_agg(distinct p.name, ', ') as projects
      from public.runs r left join public.projects p on p.id = r.project_id
     where r.cloud_session_id is not null group by 1
    union
    select s.session_id, null from public.agent_starts s where s.session_id is not null),
  found as (
    select left(encode(sha256(convert_to(n.session, 'UTF8')), 'hex'), 12) as run, n.session, max(n.projects) as projects
      from named n group by n.session)
  select f.run, coalesce(p.name, f.projects), a.title, a.id
    from found f
    left join public.agent_starts s on s.session_id = f.session
    left join public.approvals a on a.id = s.approval_id
    left join public.tasks t on t.id = a.task_id
    left join public.projects p on p.id = t.project_id
   where f.run = any (lesson_sources.runs);
$$;

revoke all on public.lesson_decisions from anon, authenticated;
grant select on public.lesson_decisions to authenticated;
revoke all on function public.begin_lesson(int, text, text), public.settle_lesson(uuid, text, text, text),
                       public.lesson_sources(text[]) from public, anon, authenticated;
grant execute on function public.begin_lesson(int, text, text), public.lesson_sources(text[]) to authenticated;
grant execute on function public.settle_lesson(uuid, text, text, text) to service_role;
