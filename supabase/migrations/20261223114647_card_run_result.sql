-- A confirmed automation card shows how its run went, instead of sending the
-- owner to look for it on another page.
alter table public.chat_actions add column run_id uuid references public.runs (id) on delete set null;
create index chat_actions_run_idx on public.chat_actions (run_id);

-- Cards confirmed before this. A card and its run are written in one
-- transaction, so they carry the same time.
update public.chat_actions c set run_id = r.id
  from public.runs r
 where c.kind = 'automation' and c.state = 'confirmed'
   and r.automation_id = c.automation_id and r.created_at = c.settled_at;

-- As before, plus the run.
create or replace view public.chat_cards with (security_invoker = true) as
select c.id, m.conversation_id, c.message_id, c.kind, c.state, c.decision, c.created_at, c.settled_at,
       coalesce(c.title, a.title, u.name) as title,
       coalesce(c.spec, a.detail) as detail,
       coalesce(p.name, n.repo) as project,
       a.gate_type,
       a.decision as approval_decision,
       u.enabled as automation_on,
       u.notify,
       w.status as run_status,
       w.summary as run_summary
  from public.chat_actions c
  join public.messages m on m.id = c.message_id
  left join public.approvals a on a.id = c.approval_id
  left join public.tasks t on t.id = a.task_id
  left join public.runs n on n.id = a.run_id
  left join lateral (
    select r.project_id from public.resources r
     where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
  left join public.projects p on p.id = coalesce(c.project_id, t.project_id, r.project_id)
  left join public.automations u on u.id = c.automation_id
  left join public.runs w on w.id = c.run_id;

-- As before, plus: remembers the run it started.
create or replace function public.confirm_chat_action(action uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  card    public.chat_actions;
  started uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  -- Holds the card, so a double tap cannot do it twice.
  select * into card from public.chat_actions c where c.id = confirm_chat_action.action for update;
  if not found then raise exception 'That card no longer exists.'; end if;
  if card.state <> 'suggested' then raise exception 'This card was already %.', card.state; end if;

  if card.kind = 'task' then
    perform public.send_chat_as_spec(card.message_id, card.title, card.spec, card.project_id);
  elsif card.kind = 'approval' then
    if not public.decide_approval(card.approval_id, card.decision, 'web') then
      raise exception 'This approval was already decided somewhere else.';
    end if;
  else
    if exists (select 1 from public.runs r where r.automation_id = card.automation_id and r.status = 'running') then
      raise exception 'It is already running. Try again when it has finished.';
    end if;
    started := public.run_automation(card.automation_id);
  end if;
  update public.chat_actions c set state = 'confirmed', settled_at = now(), run_id = started where c.id = card.id;
end $$;
