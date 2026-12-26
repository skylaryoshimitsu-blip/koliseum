-- Hand-offs, Step 3: check that it worked, and report.
--
-- Once something is live, Koliseum opens the site and runs the agent's check SQL. Then
-- an agent looks at the site in a real browser, because most sites are an empty page
-- until a browser fills them in. It ends in one report. Nothing here undoes or fixes
-- anything: that takes a tap.

-- What to look for on the live site, as it was on the page: [{ path, says }].
alter table public.go_lives add column site jsonb not null default '[]';

create table public.go_live_checks (
  id          uuid primary key default gen_random_uuid(),
  go_live_id  uuid not null references public.go_lives (id) on delete cascade,
  -- checking: Koliseum itself. looking: the agent. fine: wrong, and the owner said it is fine.
  state       text not null default 'checking' check (state in ('checking', 'looking', 'right', 'partly', 'wrong', 'fine')),
  -- [{ what, ok, said }]. ok is null when it could not be checked.
  results     jsonb not null default '[]',
  -- What the agent said it saw, or why nobody looked.
  report      text,
  session_id  text,
  session_url text,
  looking_at  timestamptz,
  held_until  timestamptz,
  -- The task an agent was given to fix it.
  fix_id      uuid references public.approvals (id) on delete set null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index go_live_checks_go_live_idx on public.go_live_checks (go_live_id, created_at desc);
create index go_live_checks_session_idx on public.go_live_checks (session_id);
create index go_live_checks_fix_idx on public.go_live_checks (fix_id);
create unique index go_live_checks_once_idx on public.go_live_checks (go_live_id) where state in ('checking', 'looking');
alter table public.go_live_checks enable row level security;
create policy owner_read on public.go_live_checks for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.go_live_checks from anon, authenticated;
grant select on public.go_live_checks to authenticated;

-- As before, plus the last check.
create or replace function public.task_go_live(approval uuid, url text) returns jsonb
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
               select jsonb_object_agg(c.name, c.state order by c.created_at) from public.database_changes c where c.go_live_id = g.id), '{}'),
             'check', (select to_jsonb(k) - 'held_until' - 'session_id' from public.go_live_checks k
                        where k.go_live_id = g.id order by k.created_at desc limit 1))
        from public.go_lives g where g.url = task_go_live.url and g.state <> 'cancelled'
       order by g.created_at desc limit 1));
end $$;

-- As before, plus check SQL and what to look for on the site.
drop function public.begin_go_live(uuid, text, text, jsonb, timestamptz);
create function public.begin_go_live(approval uuid, url text, sha text, files jsonb, at timestamptz default null, site jsonb default '[]') returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  pull jsonb := public.task_go_live(begin_go_live.approval, begin_go_live.url); -- checks the owner
  sql  jsonb := coalesce(begin_go_live.files, '[]');
  looks jsonb := coalesce(begin_go_live.site, '[]');
  made uuid;
begin
  if private.agent_busy(begin_go_live.approval) then
    raise exception 'An agent is still working on this. Wait for it to finish, or stop it.';
  end if;
  if jsonb_typeof(sql) <> 'array' or exists (
    select 1 from jsonb_array_elements(sql) f
     where (f ->> 'when' in ('before', 'after', 'check') and f ->> 'sha' ~ '^[0-9a-f]{40}$' and length(f ->> 'name') between 1 and 200) is not true)
  then raise exception 'That did not go through. Look at it again.'; end if;
  if jsonb_typeof(looks) <> 'array' or jsonb_array_length(looks) > 5 or exists (
    select 1 from jsonb_array_elements(looks) l
     where (l ->> 'path' ~ '^/[^[:space:]]{0,200}$' and length(l ->> 'says') between 1 and 200) is not true)
  then raise exception 'That did not go through. Look at it again.'; end if;
  if sql <> '[]' and pull -> 'database' ->> 'id' is null then raise exception '%', pull -> 'database' ->> 'problem'; end if;
  if begin_go_live.at < now() - interval '1 minute' then raise exception 'That time has passed. Pick a later one.'; end if;
  if begin_go_live.at > now() + interval '60 days' then raise exception 'Pick a time in the next 60 days.'; end if;
  begin
    insert into public.go_lives (approval_id, url, repo, number, head_sha, database_id, files, run_at, site)
    values (begin_go_live.approval, begin_go_live.url, pull ->> 'repo', (pull ->> 'number')::int, begin_go_live.sha,
            case when sql <> '[]' then pull -> 'database' ->> 'id' end, sql, coalesce(begin_go_live.at, now()), looks)
    returning id into made;
  exception when unique_violation then
    raise exception 'It is already set to go live.';
  end;
  if begin_go_live.at is null then perform private.send_go_live(made); end if;
  return made;
end $$;

-- As before, but check SQL is not something left to run.
create or replace function public.fix_go_live(go_live uuid) returns uuid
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
               where f ->> 'when' <> 'check' and not exists (select 1 from public.database_changes c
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

-- Starting one ---------------------------------------------------------------
create function private.start_go_live_check(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  insert into public.go_live_checks (go_live_id) values (start_go_live_check.go_live) returning id into made;
  perform private.send_go_live_check(made);
end $$;

create function private.send_go_live_check(go_live_check uuid) returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/go-live',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'engine_tick_secret')),
    body := jsonb_build_object('check', send_go_live_check.go_live_check),
    timeout_milliseconds := 30000);
$$;

-- As before, but what can be checked is told about once it was.
create or replace function private.alert_go_live() returns trigger
language plpgsql security definer set search_path = '' as $$
declare about text := (select a.title from public.approvals a where a.id = new.approval_id);
begin
  if new.state = 'stopped' then
    perform private.add_alert('alerts', 'Going live stopped', about || ': ' || coalesce(new.error, ''), '/tasks/' || new.approval_id || '#pull-request');
  elsif new.live_url is not null or new.files @> '[{"when": "check"}]' then
    perform private.start_go_live_check(new.id);
  else
    perform private.add_alert('agents', 'It is live', about, '/tasks/' || new.approval_id || '#pull-request');
  end if;
  return null;
end $$;

-- For the function -------------------------------------------------------------
create function public.claim_go_live_check(go_live_check uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  k  public.go_live_checks;
  it public.go_lives;
begin
  update public.go_live_checks c set held_until = now() + interval '3 minutes'
   where c.id = claim_go_live_check.go_live_check and c.state = 'checking' and coalesce(c.held_until, now()) <= now()
  returning * into k;
  if not found then return null; end if;
  select * into it from public.go_lives g where g.id = k.go_live_id;
  return jsonb_build_object(
    'repo', it.repo, 'url', it.url, 'live_url', it.live_url, 'site', it.site, 'database_id', it.database_id,
    'files', (select coalesce(jsonb_agg(f order by n), '[]') from jsonb_array_elements(it.files) with ordinality as e (f, n) where f ->> 'when' = 'check'),
    'key', private.project_database(it.repo) ->> 'key',
    'same_database', it.database_id is null or it.database_id = private.project_database(it.repo) ->> 'id',
    'title', (select a.title from public.approvals a where a.id = it.approval_id),
    'spec', (select a.detail from public.approvals a where a.id = it.approval_id));
end $$;

-- What Koliseum found. True when an agent should look now: only this one call may start it.
create function public.save_go_live_check(go_live_check uuid, results jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  wrong boolean := save_go_live_check.results @> '[{"ok": false}]';
  site  boolean;
begin
  update public.go_live_checks c set results = save_go_live_check.results
   where c.id = save_go_live_check.go_live_check and c.state = 'checking';
  if not found then return false; end if;
  select g.live_url is not null into site from public.go_live_checks c join public.go_lives g on g.id = c.go_live_id
   where c.id = save_go_live_check.go_live_check;
  if wrong or not site then
    perform private.end_go_live_check(save_go_live_check.go_live_check, case when wrong then 'wrong' else 'right' end, null);
    return false;
  end if;
  update public.go_live_checks c set state = 'looking', looking_at = now() where c.id = save_go_live_check.go_live_check;
  return true;
end $$;

-- The session that looks, or why there is none.
create function public.save_go_live_look(go_live_check uuid, session_id text default null, session_url text default null, error text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if save_go_live_look.session_id is null then
    perform private.end_go_live_check(save_go_live_look.go_live_check, 'partly', 'No agent looked at the site: ' || coalesce(save_go_live_look.error, 'it did not start') || '.');
  else
    update public.go_live_checks c
       set session_id = regexp_replace(save_go_live_look.session_id, '^(cse|session)_', ''), session_url = save_go_live_look.session_url
     where c.id = save_go_live_look.go_live_check and c.state = 'looking';
  end if;
end $$;

-- How it ended ---------------------------------------------------------------
create function private.go_live_check_title(state text) returns text
language sql immutable set search_path = '' as $$
  select case go_live_check_title.state when 'right' then 'Live and checked' when 'partly' then 'Live, but not fully checked'
              else 'Live, but something is wrong' end;
$$;

create function private.go_live_check_text(results jsonb, report text) returns text
language sql immutable set search_path = '' as $$
  select concat_ws(E'\n\n',
    (select string_agg(case when r -> 'ok' = 'true' then '✓ ' when r -> 'ok' = 'false' then '✕ ' else 'Not checked: ' end
              || (r ->> 'what') || coalesce('. ' || (r ->> 'said'), ''), E'\n' order by n)
       from jsonb_array_elements(go_live_check_text.results) with ordinality as e (r, n)),
    go_live_check_text.report);
$$;

-- One alert and one Discord post, each with its own switch. A late answer can still
-- replace "not fully checked".
create function private.end_go_live_check(go_live_check uuid, state text, report text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  k       public.go_live_checks;
  about   public.approvals;
  live    text;
  kind    text;
  title   text;
  body    text;
  address text;
begin
  update public.go_live_checks c
     set state = case when end_go_live_check.state = 'right' and c.results @> '[{"ok": null}]' then 'partly' else end_go_live_check.state end,
         report = left(nullif(btrim(end_go_live_check.report, E' \t\r\n'), ''), 4000), finished_at = now()
   where c.id = end_go_live_check.go_live_check
     and (c.state in ('checking', 'looking') or c.state = 'partly' and end_go_live_check.state <> 'partly')
  returning * into k;
  if not found then return; end if;
  select a.* into about from public.approvals a join public.go_lives g on g.approval_id = a.id where g.id = k.go_live_id;
  select g.live_url into live from public.go_lives g where g.id = k.go_live_id;
  kind := case when k.state = 'wrong' then 'alerts' else 'reports' end;
  title := private.go_live_check_title(k.state);
  body := private.go_live_check_text(k.results, k.report);
  perform private.add_alert(kind, title, about.title, '/tasks/' || about.id || '#pull-request');

  if exists (select 1 from public.settings s where s.key = 'discord_off' and s.value ? kind) then return; end if;
  begin
    address := public.discord_webhook_url(case when kind = 'alerts' then 'logs' else 'reports' end);
    if address is not null then
      perform net.http_post(
        url := address,
        body := jsonb_build_object('content', left('**' || title || ': ' || about.title || E'**\n' || concat_ws(E'\n', body, live), 1990),
          'flags', 4, 'allowed_mentions', '{"parse": []}'::jsonb),
        headers := '{"Content-Type": "application/json"}', timeout_milliseconds := 10000);
    end if;
  exception when others then
    raise warning 'live check not posted: %', sqlerrm; -- It is still in Koliseum.
  end;
end $$;

-- What the agent saw is the summary it saves for its session. It is kept with the check
-- and not on the run, where it would be sent as a work report too.
create function private.take_live_look() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  look    uuid := (select c.id from public.go_live_checks c where c.session_id = new.cloud_session_id);
  verdict text;
begin
  if look is null or new.summary like 'Ended without a written summary.%' then return new; end if;
  verdict := lower((regexp_match(new.summary, '^\W*live check:\W*(right|wrong)\M', 'i'))[1]);
  perform private.end_go_live_check(look, coalesce(verdict, 'partly'), regexp_replace(new.summary, '^\W*live check:[^\n]*\n?', '', 'i'));
  new.summary := null;
  return new;
end $$;
create trigger runs_live_look before insert or update of summary on public.runs
  for each row when (new.cloud_session_id is not null and new.summary is not null) execute function private.take_live_look();

-- As before, plus the sessions that look at a live site, which are filed under its repo.
create or replace function public.agent_session_repo(cloud text, session text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('repo', s.repo, 'worked', exists (
           select 1 from public.runs r
            where r.claude_session_id = agent_session_repo.session and r.repo = s.repo
              and (r.commits > 0 or r.pushes > 0 or r.prs <> '[]')))
    from (select a.repo, a.created_at from public.agent_starts a where a.session_id = agent_session_repo.cloud
          union all
          select g.repo, c.created_at from public.go_live_checks c join public.go_lives g on g.id = c.go_live_id
           where c.session_id = agent_session_repo.cloud) s
   order by s.created_at desc limit 1;
$$;

-- As before, but the report says how a live check ended, so its session raises no alert.
create or replace function private.alert_run() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  job    public.automations;
  gate   uuid;
  about  text;
  report text := '/reports?open=' || new.id;
begin
  if new.kind = 'agent_session' then
    if exists (select 1 from public.go_live_checks c where c.session_id = new.cloud_session_id) then return null; end if;
    -- The task it was started on from here, if it was.
    select a.id, a.title into gate, about from public.agent_starts s join public.approvals a on a.id = s.approval_id
     where s.session_id = new.cloud_session_id order by s.created_at desc limit 1;
    if new.status = 'stale' then
      -- Any other session that goes quiet was just left open, and one with a gate waits for its answer.
      if gate is not null and not exists (select 1 from public.approvals a where a.run_id = new.id and a.decision = 'pending') then
        perform private.add_alert('alerts', 'An agent is stuck', about || ': nothing heard for 2 hours', '/tasks/' || gate, 'stuck:' || new.cloud_session_id, '6 hours');
      end if;
      return null;
    end if;
    -- One session can have a run in each of its repos.
    perform private.add_alert('agents',
      case new.status when 'failed' then 'Agent failed' when 'cancelled' then 'Agent stopped' else 'Agent finished' end,
      coalesce(about, (select p.name from public.projects p where p.id = new.project_id), new.repo),
      case when gate is null then '/runs' else '/tasks/' || gate end, 'finished:' || new.claude_session_id, '10 minutes');
    return null;
  end if;

  if new.status = 'stale' then return null; end if;
  select * into job from public.automations a where a.id = new.automation_id;
  if new.status = 'failed' then
    perform private.add_alert('alerts', job.name || ' failed', new.summary, '/settings/automations', 'run:' || new.id);
  elsif job.action = 'work.report' and new.output is not null then
    perform private.add_alert('reports', 'Work report', new.summary, report, 'run:' || new.id);
  elsif job.action = 'morning.brief' then
    perform private.add_alert('reports', 'Morning brief', new.summary, report, 'run:' || new.id);
  elsif job.action = 'deploy.triage' and new.trigger_key like 'event:%' then
    perform private.add_alert('alerts', 'Deploy failed', new.summary, report, 'run:' || new.id);
  elsif job.action = 'engine.check' and new.summary !~ '^(\d+) of \1 connections syncing · 0 of ' then
    perform private.add_alert('alerts', 'Engine check found a problem', new.summary, '/projects', 'run:' || new.id);
  end if;
  return null;
end $$;

-- Every minute: what has to be sent again, and what will not end by itself.
create function private.tick_go_live_checks() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.end_go_live_check(c.id, 'partly', 'Koliseum could not finish its own checks.')
     from public.go_live_checks c where c.state = 'checking' and c.created_at < now() - interval '15 minutes';
  perform private.send_go_live_check(c.id)
     from public.go_live_checks c where c.state = 'checking' and coalesce(c.held_until, c.created_at + interval '1 minute') < now();
  perform private.end_go_live_check(c.id, 'partly', 'An agent was sent to look at the site, but did not say what it saw.')
     from public.go_live_checks c
    where c.state = 'looking' and (c.looking_at < now() - interval '30 minutes'
      or c.session_id is null and c.looking_at < now() - interval '5 minutes'
      or exists (select 1 from public.runs r where r.cloud_session_id = c.session_id)
         and not exists (select 1 from public.runs r where r.cloud_session_id = c.session_id
                          and (r.status = 'running' or r.finished_at > now() - interval '3 minutes')));
end $$;
select cron.schedule('go-live-checks', '* * * * *', 'select private.tick_go_live_checks()');

-- The owner's buttons ----------------------------------------------------------
-- The latest check of what is live now, held so that two taps do one thing.
create function private.last_go_live_check(go_live uuid) returns public.go_live_checks
language plpgsql security definer set search_path = '' as $$
declare k public.go_live_checks;
begin
  perform private.require_owner();
  perform 1 from public.go_lives g where g.id = last_go_live_check.go_live and g.state = 'live' for update;
  select * into k from public.go_live_checks c where c.go_live_id = last_go_live_check.go_live order by c.created_at desc limit 1;
  return k;
end $$;

create function public.check_go_live_again(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare k public.go_live_checks := private.last_go_live_check(check_go_live_again.go_live);
begin
  if k.id is null or k.state not in ('wrong', 'partly') then raise exception 'There is nothing to check again. Look at it again.'; end if;
  perform private.start_go_live_check(check_go_live_again.go_live);
end $$;

create function public.accept_go_live(go_live uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare k public.go_live_checks := private.last_go_live_check(accept_go_live.go_live);
begin
  if k.id is null or k.state <> 'wrong' or k.fix_id is not null then raise exception 'That was already settled. Look at it again.'; end if;
  update public.go_live_checks c set state = 'fine' where c.id = k.id;
end $$;

-- A new task, because the code is merged. The tap approves it.
create function public.fix_live(go_live uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  k     public.go_live_checks := private.last_go_live_check(fix_live.go_live);
  it    public.go_lives;
  about public.approvals;
  why   text;
  task  uuid;
  gate  uuid;
begin
  if k.id is null or k.state <> 'wrong' or k.fix_id is not null then raise exception 'There is nothing to fix there any more.'; end if;
  select * into it from public.go_lives g where g.id = k.go_live_id;
  select * into about from public.approvals a where a.id = it.approval_id;
  why := it.url || ' is merged and live' || coalesce(' at ' || it.live_url, '') || ', and a check afterwards found something wrong:' || E'\n\n' ||
    private.go_live_check_text(k.results, k.report) || E'\n\n' ||
    'Find out why and fix it. SQL that already ran is not run again, so never edit those files: put what is needed in new files with new names.' || E'\n\n' ||
    'What the work was, for reference:' || E'\n\n' || coalesce(about.detail, '');
  insert into public.tasks (project_id, title, spec)
  select t.project_id, left('Fix: ' || about.title, 200), why from public.tasks t where t.id = about.task_id returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id, decision, decided_from, decided_at)
  values ('spec', left('Fix: ' || about.title, 200), why, task, 'approved', 'web', now()) returning id into gate;
  perform public.start_agent(gate);
  update public.go_live_checks c set fix_id = gate where c.id = k.id;
  return gate;
end $$;

-- As before, plus the live checks.
create or replace view public.reports with (security_invoker = true) as
  select r.id, a.action as kind, r.summary, coalesce(r.output, r.summary) as body, r.status,
         a.action = 'work.report' and r.output is not null as has_pdf,
         coalesce(
           -- A work report can cover several projects. A client's has its own report.
           case when a.action = 'work.report' and split_part(r.trigger_key, ':', 5) = 'own' then
             (select array_agg(distinct s.project_id) from public.runs s join public.projects p on p.id = s.project_id
               where s.claude_session_id = split_part(r.trigger_key, ':', 4) and p.kind <> 'client') end,
           array_remove(array[r.project_id], null)) as project_ids,
         r.started_at as at, t.id as fix_task, t.status as fix_status, f.id as fix_approval, f.decision as fix_decision
    from public.runs r join public.automations a on a.id = r.automation_id
    -- What a failed deploy was filed as, and whether its fix was asked for.
    left join public.tasks t on a.action = 'deploy.triage' and r.trigger_key = 'event:' || t.source_key
    left join public.approvals f on f.task_id = t.id
   where a.action in ('work.report', 'morning.brief', 'database.check', 'deploy.triage') and r.status <> 'running'
  union all
  select n.id, 'weekly.report', null, n.body, 'succeeded', n.pdf is not null, '{}'::uuid[], n.at, null, null, null, null
    from public.notices n where n.kind = 'reports'
  union all
  select c.id, 'live.check', a.title, private.go_live_check_title(c.state) || E'.\n\n' || private.go_live_check_text(c.results, c.report) || coalesce(E'\n\n' || g.live_url, ''),
         case when c.state in ('wrong', 'fine') then 'failed' else 'succeeded' end, false,
         array_remove(array[t.project_id], null), c.finished_at, null, null, null, null
    from public.go_live_checks c join public.go_lives g on g.id = c.go_live_id
    join public.approvals a on a.id = g.approval_id left join public.tasks t on t.id = a.task_id
   where c.finished_at is not null;

revoke all on function private.start_go_live_check(uuid), private.send_go_live_check(uuid), private.end_go_live_check(uuid, text, text),
  private.take_live_look(), private.tick_go_live_checks(), private.last_go_live_check(uuid),
  private.go_live_check_title(text), private.go_live_check_text(jsonb, text),
  public.begin_go_live(uuid, text, text, jsonb, timestamptz, jsonb), public.claim_go_live_check(uuid), public.save_go_live_check(uuid, jsonb),
  public.save_go_live_look(uuid, text, text, text), public.check_go_live_again(uuid), public.accept_go_live(uuid), public.fix_live(uuid)
  from public, anon, authenticated;
grant execute on function public.begin_go_live(uuid, text, text, jsonb, timestamptz, jsonb), public.check_go_live_again(uuid),
  public.accept_go_live(uuid), public.fix_live(uuid), private.go_live_check_title(text), private.go_live_check_text(jsonb, text) to authenticated;
grant execute on function public.claim_go_live_check(uuid), public.save_go_live_check(uuid, jsonb), public.save_go_live_look(uuid, text, text, text) to service_role;
