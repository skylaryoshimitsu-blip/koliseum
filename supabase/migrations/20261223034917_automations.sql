-- Phase 3, Step 2: automations.
--
-- One row per automation. What an automation does is a named job in
-- packages/core/src/jobs/automations, so changing that is a code change; the
-- owner switches one on or off, or runs it once, through the two functions
-- below. Every execution is a row in public.runs with kind 'automation'.

create table public.automations (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  trigger_kind    text not null check (trigger_kind in ('event', 'schedule', 'manual')),
  -- event:    {"type": "deployment.error", "filters": {"target": "production"}}
  -- schedule: {"cron": "0 8 * * *"}, five fields, Asia/Manila time
  trigger         jsonb not null default '{}'::jsonb,
  action          text not null,
  gate            text not null default 'none'
                  check (gate in ('none', 'before_send', 'prod_merge', 'prod_sql')),
  notify          text not null default 'both' check (notify in ('discord', 'home', 'both')),
  enabled         boolean not null default false,
  -- When it was last switched on: nothing from before then is ever run.
  enabled_at      timestamptz,
  -- Set the first time it is switched on, two weeks out.
  probation_until timestamptz,
  created_at      timestamptz not null default now(),
  check (trigger_kind <> 'event' or trigger ? 'type'),
  check (trigger_kind <> 'schedule' or trigger ? 'cron'),
  check (not enabled or enabled_at is not null)
);

alter table public.automations enable row level security;
create policy owner_read on public.automations for select to authenticated using (private.is_owner());
alter publication supabase_realtime add table public.automations;

-- Runs -------------------------------------------------------------------
-- trigger_key names what set a run off (one event, one scheduled time, one
-- click), so the same trigger can never run an automation twice.
alter table public.runs
  add column automation_id uuid references public.automations (id) on delete set null,
  add column trigger_key   text,
  add column output        text,
  add constraint runs_automation_trigger_key unique (automation_id, trigger_key),
  alter column claude_session_id drop not null,
  add constraint runs_session_check check (kind = 'automation' or claude_session_id is not null);

-- Track record, under the reader's own row level security.
create view public.automation_stats with (security_invoker = true) as
select a.id as automation_id,
       count(r.id) filter (where r.status in ('succeeded', 'failed', 'stale')) as finished,
       count(r.id) filter (where r.status = 'succeeded') as clean,
       count(r.id) filter (where r.started_at > now() - interval '24 hours') as last_day
  from public.automations a
  left join public.runs r on r.automation_id = a.id
 group by a.id;

-- Owner controls ---------------------------------------------------------
create function public.set_automation_enabled(automation_id uuid, turn_on boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner() is not true then
    raise exception 'not authorised';
  end if;
  update public.automations a
     set enabled = turn_on,
         enabled_at = case when turn_on then now() end,
         probation_until = case when turn_on
           then coalesce(a.probation_until, now() + interval '14 days')
           else a.probation_until end
   where a.id = set_automation_enabled.automation_id
     and a.enabled is distinct from turn_on;
end $$;

-- Records the run, then asks the engine to carry it out.
create function public.run_automation(automation_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  run_id uuid;
begin
  if private.is_owner() is not true then
    raise exception 'not authorised';
  end if;
  -- Locks the automation, so a double click cannot start it twice.
  perform 1 from public.automations a where a.id = run_automation.automation_id for update;
  if not found then
    raise exception 'no such automation';
  end if;
  if exists (select 1 from public.runs r
              where r.automation_id = run_automation.automation_id and r.status = 'running') then
    raise exception 'already running';
  end if;

  insert into public.runs (kind, source, automation_id, trigger_key)
  values ('automation', 'engine', run_automation.automation_id, 'manual:' || gen_random_uuid())
  returning id into run_id;

  perform net.http_post(
    url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/engine-tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s
                           where s.name = 'engine_tick_secret')),
    body := jsonb_build_object('automation_run', run_id),
    timeout_milliseconds := 55000
  );
  return run_id;
end $$;

revoke all on function public.set_automation_enabled(uuid, boolean) from public, anon;
revoke all on function public.run_automation(uuid) from public, anon;
grant execute on function public.set_automation_enabled(uuid, boolean) to authenticated;
grant execute on function public.run_automation(uuid) to authenticated;

-- Discord ----------------------------------------------------------------
-- The channel webhook addresses are secrets, kept in Vault. Only the engine
-- (service role) may read one.
create function public.discord_webhook_url(channel text)
returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret from vault.decrypted_secrets s
   where s.name = 'discord_' || channel || '_webhook';
$$;
revoke all on function public.discord_webhook_url(text) from public, anon, authenticated;
grant execute on function public.discord_webhook_url(text) to service_role;

-- The first automation: a small daily check that proves the runner. It ships
-- switched off; the four from the Phase 3 spec follow, each in its own change.
insert into public.automations (name, trigger_kind, trigger, action, notify)
values ('Engine check', 'schedule', '{"cron": "45 7 * * *"}', 'engine.check', 'home');
