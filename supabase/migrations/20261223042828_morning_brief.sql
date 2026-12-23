-- Phase 3, Step 3, automation 2: the morning brief, 8:00 AM Manila.
-- Ships switched off, like every automation.
insert into public.automations (name, trigger_kind, trigger, action, notify)
values ('Morning brief', 'schedule', '{"cron": "0 8 * * *"}', 'morning.brief', 'both');
