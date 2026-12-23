-- Phase 3, Step 3, automation 4: failed-deploy triage.

-- What a task came from, so the same failed deploy never makes two.
alter table public.tasks add column source_key text unique;

-- The task a gate is for. A task has one gate, however often Start fix is tapped.
alter table public.approvals
  add column task_id uuid unique references public.tasks (id) on delete cascade;

-- Start fix: ask the owner to approve work on a task. Returns the gate it has.
-- It only asks; nothing starts work when the gate is approved.
create function public.start_fix(task uuid)
returns table (id uuid, decision text, decided_from text)
language sql set search_path = '' as $$
  insert into public.approvals (gate_type, title, detail, task_id)
  select 'spec', t.title, t.spec, t.id from public.tasks t where t.id = start_fix.task
  on conflict (task_id) do nothing;
  select a.id, a.decision, a.decided_from from public.approvals a where a.task_id = start_fix.task;
$$;
revoke all on function public.start_fix(uuid) from public, anon, authenticated;
grant execute on function public.start_fix(uuid) to service_role;

-- Only a bot's own message can carry a button that works. Its token is a
-- secret, kept in Vault next to the channel addresses; only the engine reads it.
create function public.discord_bot()
returns table (token text, channel_id text)
language sql stable security definer set search_path = '' as $$
  select (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'discord_bot_token'),
         (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'discord_approvals_channel_id');
$$;
revoke all on function public.discord_bot() from public, anon, authenticated;
grant execute on function public.discord_bot() to service_role;

-- Ships switched off, like every automation.
insert into public.automations (name, trigger_kind, trigger, action, notify)
values ('Failed-deploy triage', 'event', '{"type": "deployment.error"}', 'deploy.triage', 'both');
