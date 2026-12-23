-- Phase 3, Step 3, automation 1: the session work report.

-- Measured by agent-kit over the whole session and sent when it closes.
alter table public.runs
  add column agent_seconds    integer check (agent_seconds >= 0),
  add column hands_on_seconds integer check (hands_on_seconds >= 0);

-- Ships switched off, like every automation.
insert into public.automations (name, trigger_kind, trigger, action, notify)
values ('Session work report', 'event', '{"type": "run.finished"}', 'work.report', 'both');
