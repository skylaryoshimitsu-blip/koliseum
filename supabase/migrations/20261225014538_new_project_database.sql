-- Phase 6.5, Step 2: a new project can have its own Supabase database.
--
-- Vercel makes it and connects it, on the free plan only. These two functions are as
-- before, and also remember whether one was asked for and which one was made.

alter table public.new_projects
  add column with_database boolean not null default false,
  -- The Supabase project ref.
  add column database_id   text check (database_id ~ '^[a-z]{20}$');

drop function public.begin_new_project(text, text, text, text);
drop function public.settle_new_project(uuid, text, text, text);

-- Records the owner's tap before anything is made. The lock on the row keeps two taps apart.
create function public.begin_new_project(name text, kind text, about text, repo text,
                                         with_database boolean default false)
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
           kind = begin_new_project.kind, about = btrim(begin_new_project.about, E' \t\r\n'),
           -- One that is already made stays part of the project.
           with_database = begin_new_project.with_database or n.database_id is not null
     where n.id = it.id returning * into it;
    return it;
  end if;
  perform public.check_new_project(begin_new_project.name, begin_new_project.repo);
  insert into public.new_projects (name, kind, about, repo, with_database)
  values (btrim(begin_new_project.name), begin_new_project.kind, btrim(begin_new_project.about, E' \t\r\n'), begin_new_project.repo,
          begin_new_project.with_database)
  returning * into it;
  return it;
end $$;

-- What became of it. With no error and every id it is finished: the project appears in Koliseum
-- with its repo, site and database, agents may work on it, and its first version waits for the owner.
create function public.settle_new_project(made uuid, github_id text default null, vercel_id text default null,
                                          error text default null, database_id text default null)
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
  if settle_new_project.error is not null or settle_new_project.github_id is null or settle_new_project.vercel_id is null
     or (it.with_database and settle_new_project.database_id is null) then
    update public.new_projects n
       set state = 'stopped', error = left(settle_new_project.error, 500),
           repo_made = n.repo_made or settle_new_project.github_id is not null,
           database_id = coalesce(n.database_id, settle_new_project.database_id)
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
  if it.with_database then
    insert into public.resources as r (connection_id, provider, external_id, name, url, project_id)
    select c.id, 'supabase', settle_new_project.database_id, split_part(it.repo, '/', 2),
           'https://supabase.com/dashboard/project/' || settle_new_project.database_id, project
      from public.connections c where c.provider = 'supabase' and c.secret_name = 'SB_TOKEN_MAIN'
    on conflict (connection_id, external_id) do update set project_id = excluded.project_id;
    if not found then raise exception 'SB_TOKEN_MAIN is not connected.'; end if;
  end if;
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
    case when it.with_database then
      E'It has an empty Supabase database (project ref ' || settle_new_project.database_id || E'), connected to its Vercel project.\n' ||
      E'- Vercel sets these for previews and the live site: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY for the browser, SUPABASE_URL and SUPABASE_SECRET_KEY for server code only. You cannot read the values and do not need them. In a framework other than Next.js, let browser code read names that start with NEXT_PUBLIC_.\n' ||
      E'- Put every table in supabase/migrations, with row level security on and policies for who may read and write.\n' ||
      E'- Do not apply them. That happens after the merge, so until then the page must say plainly that its database is not set up yet.\n\n'
    else
      'It has no database, keys or environment variables. If it needs one, build what works without it and say what is missing. '
    end ||
    'Open one pull request with all of it.';
  insert into public.tasks (project_id, title, spec) values (project, heading, body) returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id) values ('spec', heading, body, task) returning id into gate;
  update public.new_projects n
     set state = 'created', error = null, repo_made = true, project_id = project, approval_id = gate,
         database_id = settle_new_project.database_id
   where n.id = it.id returning * into it;
  return it;
end $$;

revoke all on function public.begin_new_project(text, text, text, text, boolean),
                       public.settle_new_project(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.begin_new_project(text, text, text, text, boolean) to authenticated;
grant execute on function public.settle_new_project(uuid, text, text, text, text) to service_role;
