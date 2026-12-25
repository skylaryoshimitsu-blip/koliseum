-- Koliseum's own alerts: a list in the app, also sent to the devices that ask for
-- them. The database raises them where things happen, so whatever writes a run,
-- an approval or a message needs to know nothing about alerts.

create table public.alerts (
  id      uuid primary key default gen_random_uuid(),
  kind    text not null check (kind in ('approvals', 'agents', 'alerts', 'reports', 'lessons', 'log')),
  -- Short, as it shows on a lock screen.
  title   text not null,
  body    text not null default '',
  -- The page it opens.
  href    text not null check (href like '/%' and href not like '//%'),
  -- What it is about, so the same thing isn't raised twice.
  key     text,
  at      timestamptz not null default now(),
  read_at timestamptz,
  -- How many devices it reached; null while there was none to send it to.
  sent    integer
);
create index alerts_at on public.alerts (at desc);
create index alerts_unread on public.alerts (at) where read_at is null;
create index alerts_key on public.alerts (key);
alter table public.alerts enable row level security;
create policy owner_read on public.alerts for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.alerts from anon, authenticated;
grant select on public.alerts to authenticated;

-- A phone or browser that shows alerts. The three values come from the browser.
create table public.push_devices (
  id         uuid primary key default gen_random_uuid(),
  endpoint   text not null unique check (endpoint like 'https://%' and length(endpoint) <= 2000),
  p256dh     text not null check (length(p256dh) between 80 and 100),
  auth       text not null check (length(auth) between 16 and 40),
  label      text not null check (length(label) between 1 and 60),
  created_at timestamptz not null default now()
);
alter table public.push_devices enable row level security;
create policy owner_read on public.push_devices for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.push_devices from anon, authenticated;
grant select (id, endpoint, label, created_at) on public.push_devices to authenticated;

-- The kinds that raise no alert. What they are about is kept either way.
insert into public.settings (key, value) values ('alerts_off', '["log"]');

create function public.switch_alert(kind text, show boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  if show is null or kind is null or kind not in ('approvals', 'agents', 'alerts', 'reports', 'lessons', 'log') then
    raise exception 'There is no such switch';
  end if;
  update public.settings s
     set value = case when show then s.value - switch_alert.kind
                      else (s.value - switch_alert.kind) || to_jsonb(switch_alert.kind) end,
         updated_at = now()
   where s.key = 'alerts_off';
end $$;

-- One alert, or with none given all of them.
create function public.read_alerts(alert uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  update public.alerts a set read_at = now()
   where a.read_at is null and (read_alerts.alert is null or a.id = read_alerts.alert);
end $$;

create function public.save_push_device(endpoint text, p256dh text, auth text, label text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare saved uuid;
begin
  perform private.require_owner();
  insert into public.push_devices as d (endpoint, p256dh, auth, label)
  values (save_push_device.endpoint, save_push_device.p256dh, save_push_device.auth, save_push_device.label)
  on conflict on constraint push_devices_endpoint_key do update
    set p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label
  returning d.id into saved;
  return saved;
end $$;

create function public.remove_push_device(device uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  delete from public.push_devices d where d.id = remove_push_device.device;
end $$;

-- For the alerts function, called with the owner's sign-in: refuses anyone else,
-- and hands over the device a test goes to.
create function public.push_test(device uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  return (select to_jsonb(d) from public.push_devices d where d.id = push_test.device);
end $$;

-- The key pair phones know Koliseum by. The function makes it once; it is kept in
-- Vault, and a second one is never taken, since devices are tied to the first.
create function public.push_key(new_key text default null) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if push_key.new_key is not null then
    perform pg_advisory_xact_lock(hashtext('push_key'));
    if not exists (select 1 from vault.secrets s where s.name = 'push_key') then
      perform vault.create_secret(push_key.new_key, 'push_key', 'Signs the alerts Koliseum sends to phones');
    end if;
  end if;
  return (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_key');
end $$;

-- An alert and where to send it, once.
create function public.claim_alert(alert uuid) returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.alerts a set sent = 0 where a.id = claim_alert.alert and a.sent is null
    returning a.id, a.title, a.body)
  select jsonb_build_object('id', c.id, 'title', c.title, 'body', c.body,
    'devices', coalesce((select jsonb_agg(to_jsonb(d)) from public.push_devices d), '[]')) from claimed c;
$$;

revoke all on function public.switch_alert(text, boolean), public.read_alerts(uuid), public.save_push_device(text, text, text, text),
  public.remove_push_device(uuid), public.push_test(uuid), public.push_key(text), public.claim_alert(uuid) from public, anon, authenticated;
grant execute on function public.switch_alert(text, boolean), public.read_alerts(uuid), public.save_push_device(text, text, text, text),
  public.remove_push_device(uuid), public.push_test(uuid) to authenticated;
grant execute on function public.push_key(text), public.claim_alert(uuid) to service_role;

-- Raising one ----------------------------------------------------------------
-- The first line, without its Markdown or the emoji in front.
create function private.first_line(words text) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(
    split_part(btrim(words, E' \r\n\t'), E'\n', 1), '[*`]', '', 'g'), '^[^[:alnum:]"(]+', '')), 180);
$$;

-- `again` is how long the same key stays quiet, for good when left out. An alert is never worth losing
-- what it is about, so a failure here is only logged.
create function private.add_alert(
  kind text, title text, body text, href text, key text default null, again interval default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.settings s where s.key = 'alerts_off' and s.value ? add_alert.kind) then return; end if;
  if exists (select 1 from public.alerts a where a.key = add_alert.key
              and (add_alert.again is null or a.at > now() - add_alert.again)) then return; end if;
  insert into public.alerts (kind, title, body, href, key)
  values (add_alert.kind, add_alert.title, coalesce(private.first_line(add_alert.body), ''), add_alert.href, add_alert.key);
exception when others then
  raise warning 'alert not raised: %', sqlerrm;
end $$;

create function private.send_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_devices) then
    perform net.http_post(
      url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/alerts',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'engine_tick_secret')),
      body := jsonb_build_object('alert', new.id),
      timeout_milliseconds := 30000);
  end if;
  return null;
exception when others then
  raise warning 'alert not sent: %', sqlerrm; -- It is still in the list.
  return null;
end $$;
create trigger alerts_send after insert on public.alerts for each row execute function private.send_alert();

-- Something needs approval, until it is decided, here or in Discord.
create function private.alert_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform private.add_alert('approvals',
      case new.gate_type when 'prod_merge' then 'Approve a merge?' when 'prod_sql' then 'Approve a database change?' else 'Needs your approval' end,
      new.title, '/#waiting', 'approval:' || new.id);
  else
    update public.alerts a set read_at = now() where a.key = 'approval:' || new.id and a.read_at is null;
  end if;
  return null;
end $$;
create trigger approvals_alert after insert on public.approvals
  for each row when (new.decision = 'pending') execute function private.alert_approval();
create trigger approvals_alert_done after update of decision on public.approvals
  for each row when (old.decision = 'pending' and new.decision <> 'pending') execute function private.alert_approval();

-- A run that ended: a session, or an automation with something to say.
create function private.alert_run() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  job    public.automations;
  gate   uuid;
  about  text;
  report text := '/reports?open=' || new.id;
begin
  if new.kind = 'agent_session' then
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
create trigger runs_alert after update of status on public.runs
  for each row when (old.status is distinct from new.status and new.status <> 'running') execute function private.alert_run();

-- What sessions post. Approvals have their own alert already.
create function private.alert_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.add_alert(new.kind,
    case new.kind when 'lessons' then 'New lesson to look at' when 'reports' then 'New report' when 'alerts' then 'A session reported a problem'
      else coalesce((select p.name from public.resources r join public.projects p on p.id = r.project_id
                      where r.provider = 'github' and r.name = new.repo limit 1), new.repo, 'Session log') end,
    new.body,
    case new.kind when 'lessons' then '/#lessons' when 'reports' then '/reports?open=' || new.id else '/log' end,
    'notice:' || new.id);
  return null;
end $$;
create trigger notices_alert after insert on public.notices
  for each row when (new.kind in ('alerts', 'reports', 'lessons', 'log')) execute function private.alert_notice();

-- New critical database warnings: one alert for each database a check found any in.
create function private.alert_warnings() returns trigger
language plpgsql security definer set search_path = '' as $$
declare found_in record;
begin
  for found_in in
    select r.name, r.project_id, w.resource_id, count(*) as n, min(w.title) as title
      from added w join public.resources r on r.id = w.resource_id
     where w.severity = 'critical' and w.new_at = w.checked_at group by 1, 2, 3
  loop
    perform private.add_alert('alerts', 'Critical database warning',
      found_in.name || ': ' || found_in.title || case when found_in.n > 1 then ' and ' || found_in.n - 1 || ' more' else '' end,
      coalesce('/projects/' || found_in.project_id, '/'), null);
  end loop;
  return null;
end $$;
create trigger database_warnings_alert after insert on public.database_warnings
  referencing new table as added for each statement execute function private.alert_warnings();

-- An agent that was started and never reported in: nothing is written, so it is looked for.
create function private.find_quiet_agents() returns void
language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  for w in select s.id, s.approval_id, a.title from public.agent_work s join public.approvals a on a.id = s.approval_id
            where s.progress = 'quiet' and s.stop_requested_at is null and s.created_at > now() - interval '1 day'
  loop
    perform private.add_alert('alerts', 'An agent is stuck', w.title || ': started, but never reported in', '/tasks/' || w.approval_id, 'quiet:' || w.id);
  end loop;
end $$;
select cron.schedule('quiet-agents', '*/5 * * * *', 'select private.find_quiet_agents()');

revoke all on function private.first_line(text), private.add_alert(text, text, text, text, text, interval), private.send_alert(),
  private.alert_approval(), private.alert_run(), private.alert_notice(), private.alert_warnings(), private.find_quiet_agents() from public, anon, authenticated;
