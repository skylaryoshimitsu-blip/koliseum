-- Phase 6.5, Step 1: new projects.
--
-- The new-project function makes the GitHub repo and the Vercel project, only after
-- the owner's tap. Every attempt is a row here, so one that stopped halfway carries on
-- where it stopped. The first version is then an ordinary task whose spec waits on Home.

create table public.new_projects (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 60),
  kind        text not null check (kind in ('zenyra', 'personal')),
  about       text not null check (length(about) between 1 and 10000),
  -- owner/name on GitHub. The Vercel project has the same name.
  repo        text not null unique check (repo ~ '^[A-Za-z0-9-]+/[a-z0-9-]+$'),
  state       text not null default 'creating' check (state in ('creating', 'stopped', 'created')),
  error       text,
  repo_made   boolean not null default false,
  project_id  uuid references public.projects (id) on delete set null,
  -- The first version's spec.
  approval_id uuid references public.approvals (id) on delete set null,
  created_at  timestamptz not null default now(),
  tried_at    timestamptz not null default now()
);
create index new_projects_project_idx on public.new_projects (project_id);
create index new_projects_approval_idx on public.new_projects (approval_id);
alter table public.new_projects enable row level security;
create policy owner_read on public.new_projects for select to authenticated
  using ((select private.is_owner_verified()));

-- Whether these can be used. Answers with the attempt to carry on with, or nothing for a new one.
create function public.check_new_project(name text, repo text)
returns setof public.new_projects
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_owner();
  if exists (select 1 from public.new_projects n where n.repo = check_new_project.repo and n.state <> 'created') then
    return query select * from public.new_projects n where n.repo = check_new_project.repo;
    return;
  end if;
  if exists (select 1 from public.projects p where lower(p.name) = lower(btrim(check_new_project.name))) then
    raise exception 'You already have a project called %.', btrim(check_new_project.name);
  end if;
  if exists (select 1 from public.resources r where r.provider = 'github' and lower(r.name) = lower(check_new_project.repo))
     or exists (select 1 from public.new_projects n where n.repo = check_new_project.repo) then
    raise exception 'You already have a repo called %.', check_new_project.repo;
  end if;
end $$;

-- Records the owner's tap before anything is made. The lock on the row keeps two taps apart.
create function public.begin_new_project(name text, kind text, about text, repo text)
returns public.new_projects
language plpgsql security definer set search_path = '' as $$
declare
  it public.new_projects;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select * into it from public.new_projects n
   where n.repo = begin_new_project.repo and n.state <> 'created' for update;
  if found then
    if it.state = 'creating' and it.tried_at > now() - interval '3 minutes' then
      raise exception 'It is already being created. Give it a minute.';
    end if;
    update public.new_projects n
       set state = 'creating', error = null, tried_at = now(), name = btrim(begin_new_project.name),
           kind = begin_new_project.kind, about = btrim(begin_new_project.about, E' \t\r\n')
     where n.id = it.id returning * into it;
    return it;
  end if;
  perform public.check_new_project(begin_new_project.name, begin_new_project.repo);
  insert into public.new_projects (name, kind, about, repo)
  values (btrim(begin_new_project.name), begin_new_project.kind, btrim(begin_new_project.about, E' \t\r\n'), begin_new_project.repo)
  returning * into it;
  return it;
end $$;

-- What became of it. With both ids it is finished: the project appears in Koliseum with
-- its repo and site, agents may work on it, and its first version waits for the owner.
create function public.settle_new_project(made uuid, github_id text default null, vercel_id text default null,
                                          error text default null)
returns public.new_projects
language plpgsql security definer set search_path = '' as $$
declare
  it      public.new_projects;
  github  uuid;
  vercel  uuid;
  project uuid;
  task    uuid;
  gate    uuid;
  heading text;
  body    text;
begin
  select * into it from public.new_projects n where n.id = settle_new_project.made and n.state = 'creating' for update;
  if not found then raise exception 'That is not being created.'; end if;
  if settle_new_project.github_id is null or settle_new_project.vercel_id is null then
    update public.new_projects n
       set state = 'stopped', error = left(settle_new_project.error, 500),
           repo_made = n.repo_made or settle_new_project.github_id is not null
     where n.id = it.id returning * into it;
    return it;
  end if;

  select c.id into strict github from public.connections c where c.provider = 'github' and c.secret_name = 'GITHUB_TOKEN_OWN';
  select c.id into strict vercel from public.connections c where c.provider = 'vercel' and c.secret_name = 'VERCEL_TOKEN_OWN';
  insert into public.projects (name, kind) values (it.name, it.kind) returning id into project;
  -- The sync may have found them already.
  insert into public.resources as r (connection_id, provider, external_id, name, url, project_id)
  values (github, 'github', settle_new_project.github_id, it.repo, 'https://github.com/' || it.repo, project),
         (vercel, 'vercel', settle_new_project.vercel_id, split_part(it.repo, '/', 2), null, project)
  on conflict (connection_id, external_id) do update set project_id = excluded.project_id;
  update public.settings s set value = s.value || to_jsonb(it.repo)
   where s.key = 'agent_repos' and not s.value ? it.repo;

  heading := 'First version of ' || it.name;
  body := 'Build the first version of ' || it.name || E'.\n\n' ||
    E'What it should do:\n\n' || it.about || E'\n\n---\n\n' ||
    E'The repo is new and holds only a README.\n\n' ||
    E'1. Install agent-kit: clone it, run its install.sh on this repo, and fill in agent-profile.yaml with prelaunch: true.\n' ||
    E'2. Write docs/SPEC.md, one page: what it does, its pages, and what is left for later.\n' ||
    E'3. Build the smallest version that is useful, and test it.\n' ||
    E'4. Add a vercel.json that names the framework, because the Vercel project has none set.\n\n' ||
    'It has no database, keys or environment variables. If it needs one, build what works without it and say what is missing. ' ||
    'Open one pull request with all of it.';
  insert into public.tasks (project_id, title, spec) values (project, heading, body) returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id) values ('spec', heading, body, task) returning id into gate;
  update public.new_projects n
     set state = 'created', error = null, repo_made = true, project_id = project, approval_id = gate
   where n.id = it.id returning * into it;
  return it;
end $$;

-- As before, and for a new project's first version too.
create or replace function public.approve_agent_job(approval uuid)
returns void
language plpgsql set search_path = '' as $$
begin
  perform private.require_owner();
  if not exists (select 1 from public.agent_list l where l.waiting_approval_id = approve_agent_job.approval)
     and not exists (select 1 from public.new_projects n join public.approvals a on a.id = n.approval_id
                      where a.id = approve_agent_job.approval and a.decision = 'pending') then
    raise exception 'That job is no longer waiting.';
  end if;
  perform public.decide_approval(approve_agent_job.approval, 'approved', 'web');
  perform public.start_agent(approve_agent_job.approval);
end $$;

revoke all on public.new_projects from anon, authenticated;
grant select on public.new_projects to authenticated;
revoke all on function public.check_new_project(text, text), public.begin_new_project(text, text, text, text),
                       public.settle_new_project(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.check_new_project(text, text), public.begin_new_project(text, text, text, text) to authenticated;
grant execute on function public.settle_new_project(uuid, text, text, text) to service_role;
