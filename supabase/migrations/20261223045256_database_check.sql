-- Phase 3, Step 3, automation 3: the nightly database check, 2:00 AM Manila.

-- What Supabase's advisors warn about right now, one row per table, function
-- or setting. The check adds what is new and deletes what has been cleared, so
-- every row is open. Events could not do this: they are never taken back.
create table public.database_warnings (
  id          uuid primary key default gen_random_uuid(),
  resource_id uuid not null references public.resources (id) on delete cascade,
  -- Supabase's own id for the finding.
  key         text not null,
  category    text not null check (category in ('security', 'performance')),
  severity    text not null check (severity in ('warning', 'critical')),
  title       text not null,
  -- When a check found it as new; null if it was there at the first check.
  new_at      timestamptz,
  -- The last check that saw it; null until one has.
  checked_at  timestamptz,
  unique (resource_id, key)
);

alter table public.database_warnings enable row level security;
create policy owner_read on public.database_warnings for select to authenticated using (private.is_owner());

-- Start from the warnings already stored, so no project turns healthy just
-- because the first check has not run. That check replaces these.
insert into public.database_warnings (resource_id, key, category, severity, title)
select e.resource_id, e.external_id, split_part(e.type, '.', 2), e.severity,
       substr(e.title, length(e.payload->>'project') + 3)
  from public.events e
 where e.type in ('advisor.security', 'advisor.performance')
   and e.severity in ('warning', 'critical')
   and e.resource_id is not null;

-- Ships switched off, like every automation.
insert into public.automations (name, trigger_kind, trigger, action, notify)
values ('Nightly database check', 'schedule', '{"cron": "0 2 * * *"}', 'database.check', 'both');
