-- Phase 4.5, Step 2: chat can suggest an action, and a card asks for the go-ahead.
--
-- A suggestion changes nothing. It is kept as a row that points at the real
-- approval, automation or project, and the card is read from those rows, not
-- from what the model says about them. Only confirm_chat_action does anything,
-- and only the owner's own page calls it: the function that writes replies
-- cannot be talked into it, because no tool reaches it.

-- What a model may use in chat gains a level. New models still start at read.
alter table public.chat_models
  drop constraint chat_models_tools_check,
  add constraint chat_models_tools_check check (tools in ('none', 'read', 'act'));
update public.chat_models set tools = 'act' where provider_id in ('anthropic', 'openai') and tools = 'read';

create table public.chat_actions (
  id            uuid primary key default gen_random_uuid(),
  message_id    uuid not null references public.messages (id) on delete cascade,
  kind          text not null check (kind in ('task', 'approval', 'automation')),
  -- A task, drafted by the model.
  title         text,
  spec          text,
  project_id    uuid references public.projects (id) on delete cascade,
  -- A decision on an approval that is waiting.
  approval_id   uuid references public.approvals (id) on delete cascade,
  decision      text check (decision in ('approved', 'rejected')),
  -- One run of an automation.
  automation_id uuid references public.automations (id) on delete cascade,
  state         text not null default 'suggested' check (state in ('suggested', 'confirmed', 'dismissed')),
  created_at    timestamptz not null default now(),
  settled_at    timestamptz,
  check (case kind
           when 'task' then title is not null and spec is not null
           when 'approval' then approval_id is not null and decision is not null
           else automation_id is not null end)
);
create index chat_actions_message_idx on public.chat_actions (message_id);
create index chat_actions_project_idx on public.chat_actions (project_id);
create index chat_actions_approval_idx on public.chat_actions (approval_id);
create index chat_actions_automation_idx on public.chat_actions (automation_id);
alter table public.chat_actions enable row level security;
create policy owner_read on public.chat_actions for select to authenticated
  using ((select private.is_owner_verified()));

-- The cards, as they stand now.
create view public.chat_cards with (security_invoker = true) as
select c.id, m.conversation_id, c.message_id, c.kind, c.state, c.decision, c.created_at, c.settled_at,
       coalesce(c.title, a.title, u.name) as title,
       coalesce(c.spec, a.detail) as detail,
       coalesce(p.name, n.repo) as project,
       a.gate_type,
       a.decision as approval_decision,
       u.enabled as automation_on,
       u.notify
  from public.chat_actions c
  join public.messages m on m.id = c.message_id
  left join public.approvals a on a.id = c.approval_id
  left join public.tasks t on t.id = a.task_id
  left join public.runs n on n.id = a.run_id
  left join lateral (
    select r.project_id from public.resources r
     where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
  left join public.projects p on p.id = coalesce(c.project_id, t.project_id, r.project_id)
  left join public.automations u on u.id = c.automation_id;

-- Suggesting ---------------------------------------------------------------
-- The reply a card may be added to: the one being written, by a model allowed
-- to suggest. Holds it, so the limit below counts every card.
create function private.require_suggesting(message uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  perform 1 from public.messages m join public.chat_models d on d.id = m.model and d.tools = 'act'
    where m.id = require_suggesting.message and m.role = 'assistant' and m.status = 'streaming' for update of m;
  if not found then raise exception 'Nothing can be suggested here.'; end if;
  if (select count(*) from public.chat_actions c where c.message_id = require_suggesting.message) >= 5 then
    raise exception 'That is enough cards for one reply.';
  end if;
end $$;

create function public.chat_suggest_task(message uuid, title text, spec text, project text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  heading text := btrim(chat_suggest_task.title);
  body    text := btrim(chat_suggest_task.spec);
  target  uuid;
begin
  perform private.require_suggesting(chat_suggest_task.message);
  if coalesce(heading, '') = '' or coalesce(body, '') = '' then
    raise exception 'Give the task a title and a spec.';
  end if;
  if length(heading) > 200 or length(body) > 50000 then
    raise exception 'Too long. A title can have 200 characters and a spec 50,000.';
  end if;
  if exists (select 1 from public.chat_actions c where c.message_id = chat_suggest_task.message and c.kind = 'task') then
    raise exception 'One task a reply. Put it all in one spec, or suggest the next one in the next reply.';
  end if;
  target := coalesce(private.find_project(nullif(btrim(chat_suggest_task.project), '')),
    (select c.project_id from public.conversations c join public.messages m on m.conversation_id = c.id
      where m.id = chat_suggest_task.message));
  insert into public.chat_actions (message_id, kind, title, spec, project_id)
  values (chat_suggest_task.message, 'task', heading, body, target);
  return jsonb_build_object('card', 'shown under your reply, waiting for Confirm', 'task', heading,
                            'project', (select p.name from public.projects p where p.id = target));
end $$;

create function public.chat_suggest_decision(message uuid, approval uuid, decision text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target public.approvals;
begin
  perform private.require_suggesting(chat_suggest_decision.message);
  if coalesce(chat_suggest_decision.decision, '') not in ('approved', 'rejected') then
    raise exception 'The decision is approved or rejected.';
  end if;
  select * into target from public.approvals a where a.id = chat_suggest_decision.approval;
  if not found then raise exception 'There is no approval with that id. Read the waiting approvals first.'; end if;
  if target.decision <> 'pending' then raise exception 'That approval was already %.', target.decision; end if;
  insert into public.chat_actions (message_id, kind, approval_id, decision)
  values (chat_suggest_decision.message, 'approval', target.id, chat_suggest_decision.decision);
  return jsonb_build_object('card', 'shown under your reply, waiting for Confirm', 'approval', target.title,
                            'decision', chat_suggest_decision.decision);
end $$;

create function public.chat_suggest_run(message uuid, automation text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target public.automations;
begin
  perform private.require_suggesting(chat_suggest_run.message);
  select * into target from public.automations a
   where regexp_replace(lower(a.name), '[^a-z0-9]', '', 'g') = regexp_replace(lower(chat_suggest_run.automation), '[^a-z0-9]', '', 'g');
  if not found then
    raise exception 'There is no automation with that name. The automations are: %.',
      (select string_agg(a.name, ', ' order by a.name) from public.automations a);
  end if;
  insert into public.chat_actions (message_id, kind, automation_id)
  values (chat_suggest_run.message, 'automation', target.id);
  return jsonb_build_object('card', 'shown under your reply, waiting for Confirm', 'automation', target.name);
end $$;

-- Settling -----------------------------------------------------------------
-- Does what the card says, with the functions Home and Automations already use.
-- If one of them refuses, the card stays as it was.
create function public.confirm_chat_action(action uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  card public.chat_actions;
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
    perform public.run_automation(card.automation_id);
  end if;
  update public.chat_actions c set state = 'confirmed', settled_at = now() where c.id = card.id;
end $$;

create function public.dismiss_chat_action(action uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.chat_actions c set state = 'dismissed', settled_at = now()
   where c.id = dismiss_chat_action.action and c.state = 'suggested';
  if not found then raise exception 'This card was already settled.'; end if;
end $$;

-- As before, plus: the task can go to a project other than the chat's.
drop function public.send_chat_as_spec(uuid, text, text);
create function public.send_chat_as_spec(message uuid, title text, spec text, project uuid default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  chat    public.conversations;
  heading text := btrim(send_chat_as_spec.title);
  body    text := btrim(send_chat_as_spec.spec);
  task    uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if coalesce(heading, '') = '' or coalesce(body, '') = '' then
    raise exception 'Give the spec a title and some text.';
  end if;
  if length(heading) > 200 or length(body) > 50000 then
    raise exception 'That spec is too long. Shorten it.';
  end if;

  -- Holds the reply, so a double click cannot send it twice.
  perform 1 from public.messages m
    where m.id = send_chat_as_spec.message and m.role = 'assistant' and m.status <> 'streaming' for update;
  if not found then raise exception 'That reply no longer exists.'; end if;
  if exists (select 1 from public.chat_specs s
              where s.message_id = send_chat_as_spec.message and s.decision <> 'rejected') then
    raise exception 'This reply has already been sent.';
  end if;

  select c.* into chat from public.conversations c
    join public.messages m on m.conversation_id = c.id where m.id = send_chat_as_spec.message;
  insert into public.tasks (project_id, title, spec, message_id)
  values (coalesce(send_chat_as_spec.project, chat.project_id), heading, body, send_chat_as_spec.message) returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id) values ('spec', heading, body, task);
end $$;

-- Reads --------------------------------------------------------------------
-- As before, plus: each approval's id, which suggesting a decision needs.
create or replace function public.chat_read_approvals(decided boolean default false)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select coalesce(jsonb_agg(line order by created_at desc), '[]') from (
    select a.created_at, jsonb_build_object(
             'id', a.id, 'project', p.name, 'type', a.gate_type, 'title', a.title, 'decision', a.decision,
             'asked', private.manila(a.created_at), 'decided', private.manila(a.decided_at))
           || case when p.kind <> 'client' then jsonb_build_object('detail', left(a.detail, 1500)) else '{}' end as line
      from public.approvals a
      left join public.tasks t on t.id = a.task_id
      left join public.runs n on n.id = a.run_id
      left join lateral (
        select r.project_id from public.resources r
         where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
      left join public.projects p on p.id = coalesce(t.project_id, r.project_id)
     where (a.decision = 'pending') <> chat_read_approvals.decided
     order by a.created_at desc limit 20) recent;
$$;

-- As before, plus: this chat's latest cards and what became of them, so the
-- model knows whether a suggestion was taken up.
create or replace function public.chat_lookup_start(conversation uuid)
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select jsonb_build_object(
    'left_usd', coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'chat_monthly_cap_usd'), 0)
                - (select month_usd from public.chat_spend),
    'project', (select p.name from public.conversations c join public.projects p on p.id = c.project_id
                 where c.id = chat_lookup_start.conversation),
    'cards', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'suggested', case c.kind when 'task' then 'task' when 'automation' then 'run' else c.decision end,
               'title', c.title, 'state', c.state) order by c.created_at), '[]')
        from (select * from public.chat_cards k where k.conversation_id = chat_lookup_start.conversation
               order by k.created_at desc limit 10) c));
$$;

revoke all on public.chat_actions, public.chat_cards from anon, authenticated;
grant select on public.chat_actions, public.chat_cards to authenticated;
revoke all on function
  private.require_suggesting(uuid),
  public.chat_suggest_task(uuid, text, text, text),
  public.chat_suggest_decision(uuid, uuid, text),
  public.chat_suggest_run(uuid, text),
  public.confirm_chat_action(uuid),
  public.dismiss_chat_action(uuid),
  public.send_chat_as_spec(uuid, text, text, uuid)
from public, anon, authenticated;
grant execute on function
  public.chat_suggest_task(uuid, text, text, text),
  public.chat_suggest_decision(uuid, uuid, text),
  public.chat_suggest_run(uuid, text),
  public.confirm_chat_action(uuid),
  public.dismiss_chat_action(uuid),
  public.send_chat_as_spec(uuid, text, text, uuid)
to authenticated;
