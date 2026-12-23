-- An agent can be started right where its spec was approved: on Home, or on the
-- task's card in chat. Until now it took asking for a card.

-- What a start card did on Confirm, now shared with the button. One at a time,
-- so two taps cannot both start one.
create function public.start_agent(approval uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  agent uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  lock table public.agent_starts in share row exclusive mode;
  insert into public.agent_starts (approval_id, repo)
  values (start_agent.approval, private.check_agent_start(start_agent.approval)) returning id into agent;
  perform net.http_post(
    url := 'https://zhdkftiljrajirtqcshi.supabase.co/functions/v1/agent-start',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-engine-secret', (select s.decrypted_secret from vault.decrypted_secrets s
                           where s.name = 'engine_tick_secret')),
    body := jsonb_build_object('start', agent),
    timeout_milliseconds := 55000
  );
  return agent;
end $$;

-- As before, but a start card uses the function above.
create or replace function public.confirm_chat_action(action uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  card    public.chat_actions;
  started uuid;
  agent   uuid;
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
  elsif card.kind = 'start' then
    agent := public.start_agent(card.approval_id);
  else
    if exists (select 1 from public.runs r where r.automation_id = card.automation_id and r.status = 'running') then
      raise exception 'It is already running. Try again when it has finished.';
    end if;
    started := public.run_automation(card.automation_id);
  end if;
  update public.chat_actions c set state = 'confirmed', settled_at = now(), run_id = started, start_id = agent
   where c.id = card.id;
end $$;

-- Every task with an approved spec, where an agent would work on it (null when
-- it may not), and how the latest one started on it is doing (null before that).
create view public.task_agents with (security_invoker = true) as
select a.id as approval_id, m.conversation_id, t.message_id, a.title, a.detail, p.name as project,
       t.status as task_status,
       coalesce(w.repo, private.agent_repo(t.project_id)) as agent_repo,
       w.progress as agent_progress, w.error as agent_error, w.session_url, w.summary as run_summary, w.prs,
       greatest(a.decided_at, w.created_at) as changed_at
  from public.approvals a
  join public.tasks t on t.id = a.task_id
  left join public.messages m on m.id = t.message_id
  left join public.projects p on p.id = t.project_id
  left join lateral (
    select * from public.agent_work g where g.approval_id = a.id order by g.created_at desc limit 1) w on true
 where a.gate_type = 'spec' and a.decision = 'approved' and (select private.is_owner_verified());

revoke all on public.task_agents from anon, authenticated;
grant select on public.task_agents to authenticated;
revoke all on function public.start_agent(uuid) from public, anon, authenticated;
grant execute on function public.start_agent(uuid) to authenticated;
