-- Phase 4, Step 2: projects, tags and search for chats, project context, and
-- handing a reply to the agent as a spec.

alter table public.conversations
  add column project_id uuid references public.projects (id) on delete set null,
  add column tags       text[] not null default '{}',
  -- What the model is told about the project: a copy taken when it was added,
  -- so what is on screen is exactly what is sent.
  add column context    text,
  add column context_at timestamptz;
create index conversations_project_idx on public.conversations (project_id);

-- The reply a task's spec was written from.
alter table public.tasks add column message_id uuid references public.messages (id) on delete set null;
create index tasks_message_idx on public.tasks (message_id);

-- Project context ----------------------------------------------------------
-- Status, links and recent activity titles. For a client's project that is all
-- of it, ever: no warnings, tasks or run summaries, and no error text from a
-- failed deploy, which can quote their code.
create function private.project_context(project uuid)
returns text
language sql stable security definer set search_path = '' as $$
  with p as (
    select * from public.projects where id = project_context.project
  ), lines (part, at, line) as (
    select 1, null::timestamptz, format('Project: %s%s', p.name, case when p.kind = 'client' then ' (client project)' else '' end) from p
    union all
    select 2, null, format('Status: %s%s', p.health, coalesce('. ' || p.health_reason, '')) from p
    union all
    select 3, null, format('Link: %s %s%s', r.provider, r.name, coalesce(' ' || r.url, ''))
      from public.resources r join p on p.id = r.project_id
     where not r.archived and not r.hidden
    union all
    (select 4, e.occurred_at, format('%s: %s%s', to_char(e.occurred_at at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI'),
            case when p.kind = 'client' and e.type = 'deployment.error' then split_part(e.title, ' failed: ', 1) || ' failed' else e.title end,
            coalesce(' ' || e.url, ''))
       from public.events e
       join public.resources r on r.id = e.resource_id and not r.archived and not r.hidden
       join p on p.id = r.project_id
      where e.type !~ '^(advisor|ci)\.' and e.type <> 'deployment.building'
      order by e.occurred_at desc limit 25)
    union all
    (select 5, null, format('%s: %s', w.severity, w.title)
       from public.database_warnings w
       join public.resources r on r.id = w.resource_id and not r.archived and not r.hidden
       join p on p.id = r.project_id and p.kind <> 'client'
      group by w.severity, w.title order by w.severity, w.title limit 20)
    union all
    (select 6, null, format('%s: %s', t.status, t.title)
       from public.tasks t join p on p.id = t.project_id and p.kind <> 'client'
      where t.status not in ('done', 'cancelled') order by t.created_at desc limit 20)
    union all
    (select 7, n.started_at, format('%s, %s: %s', to_char(n.started_at at time zone 'Asia/Manila', 'YYYY-MM-DD'), n.status, left(n.summary, 500))
       from public.runs n
       join public.resources r on r.provider = 'github' and r.name = n.repo and not r.archived and not r.hidden
       join p on p.id = r.project_id and p.kind <> 'client'
      where n.kind = 'agent_session' and n.summary is not null
      order by n.started_at desc limit 5)
  ), parts as (
    select part, string_agg(line, E'\n' order by at desc nulls last, line) as body from lines group by part
  )
  select string_agg(case part
           when 4 then E'\nRecent activity, Manila time:\n'
           when 5 then E'\nOpen database warnings:\n'
           when 6 then E'\nOpen tasks:\n'
           when 7 then E'\nRecent agent sessions:\n'
           else '' end || body, E'\n' order by part)
    from parts;
$$;
revoke all on function private.project_context(uuid) from public, anon, authenticated;

-- Organising ---------------------------------------------------------------
-- Files a chat under a project (or none) with its tags. A chat that changes
-- project drops the old one's context.
create function public.organise_chat(conversation uuid, project uuid, tags text[])
returns void
language plpgsql security definer set search_path = '' as $$
declare
  tidy text[];
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct t order by t), '{}') into tidy
    from (select lower(btrim(regexp_replace(u, '[#,\s]+', ' ', 'g'))) as t
            from unnest(organise_chat.tags) as u) as cleaned
   where t <> '';
  if cardinality(tidy) > 10 or exists (select 1 from unnest(tidy) as u where length(u) > 30) then
    raise exception 'Use up to 10 tags of up to 30 characters each.';
  end if;
  update public.conversations c
     set project_id = organise_chat.project,
         tags       = tidy,
         context    = case when c.project_id is not distinct from organise_chat.project then c.context end,
         context_at = case when c.project_id is not distinct from organise_chat.project then c.context_at end
   where c.id = organise_chat.conversation;
  if not found then raise exception 'That conversation no longer exists.'; end if;
end $$;

-- Adds the project's context to a chat, takes a fresh copy, or removes it.
create function public.set_chat_context(conversation uuid, include boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.conversations c
     set context    = case when set_chat_context.include then private.project_context(c.project_id) end,
         context_at = case when set_chat_context.include then now() end
   where c.id = set_chat_context.conversation
     and (c.project_id is not null or not set_chat_context.include);
  if not found then raise exception 'Pick a project for this chat first.'; end if;
end $$;

-- Search -------------------------------------------------------------------
-- The chat list, newest first. Every word must appear in the chat's title,
-- project, tags or messages; #word matches a tag exactly. The snippet is where
-- the first word turns up in a message. Runs as the caller, so row level
-- security decides what can be found.
create function public.search_chats(query text default null, project uuid default null)
returns table (id uuid, title text, model_id text, project_id uuid, tags text[], updated_at timestamptz, snippet text)
language sql stable set search_path = '' as $$
  with words as (
    select w, n from regexp_split_to_table(lower(btrim(coalesce(search_chats.query, ''))), '\s+') with ordinality as s (w, n) where w <> ''
  )
  select c.id, c.title, c.model_id, c.project_id, c.tags, c.updated_at,
         (select regexp_replace(substr(m.content, greatest(1, strpos(lower(m.content), f.w) - 40), 140), '\s+', ' ', 'g')
            from public.messages m, words f
           where f.n = 1 and m.conversation_id = c.id and strpos(lower(m.content), f.w) > 0
           order by m.seq limit 1)
    from public.conversations c
    left join public.projects p on p.id = c.project_id
   where (search_chats.project is null or c.project_id = search_chats.project)
     and not exists (
       select 1 from words
        where not case when w like '#_%' then replace(substr(w, 2), '-', ' ') = any (select replace(t, '-', ' ') from unnest(c.tags) as t)
              else strpos(lower(concat_ws(' ', c.title, p.name, array_to_string(c.tags, ' '))), w) > 0
                or exists (select 1 from public.messages m where m.conversation_id = c.id and strpos(lower(m.content), w) > 0)
              end)
   order by c.updated_at desc
   limit 200;
$$;

-- Send to agent as spec ----------------------------------------------------
-- Makes a task from a reply and asks for the go-ahead, the same gate a failed
-- deploy's Start fix raises. It only asks; nothing starts when it is approved.
create function public.send_chat_as_spec(message uuid, title text, spec text)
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
  values (chat.project_id, heading, body, send_chat_as_spec.message) returning id into task;
  insert into public.approvals (gate_type, title, detail, task_id) values ('spec', heading, body, task);
end $$;

-- Where each reply sent as a spec stands.
create view public.chat_specs with (security_invoker = true) as
select m.conversation_id, t.message_id, a.decision, a.created_at
  from public.tasks t
  join public.messages m on m.id = t.message_id
  join public.approvals a on a.task_id = t.id;

-- Turns --------------------------------------------------------------------
-- As before, plus: a new chat can start in a project with its context, and the
-- context is handed to the function that writes the reply.
drop function public.begin_chat_turn(uuid, text, text);
create function public.begin_chat_turn(
  conversation uuid, model text, content text, project uuid default null, with_context boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  conv     uuid := begin_chat_turn.conversation;
  body     text := nullif(btrim(begin_chat_turn.content), '');
  picked   public.chat_models;
  provider public.model_providers;
  cap      numeric;
  spent    numeric;
  reply    uuid;
  last     public.messages;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  select * into picked from public.chat_models m where m.id = begin_chat_turn.model and m.enabled;
  if not found then
    raise exception 'That model is not available. Pick another one.';
  end if;
  select * into provider from public.model_providers p where p.id = picked.provider_id;

  select (s.value #>> '{}')::numeric into cap from public.settings s where s.key = 'chat_monthly_cap_usd';
  select month_usd into spent from public.chat_spend;
  if spent >= coalesce(cap, 0) then
    raise exception 'This month''s chat limit of $% is used up.', coalesce(cap, 0);
  end if;

  if length(body) > 200000 then
    raise exception 'That message is too long. Shorten it or split it up.';
  end if;

  if conv is null then
    if body is null then raise exception 'Write a message first.'; end if;
    insert into public.conversations (title, model_id, project_id)
    values (left(split_part(body, E'\n', 1), 80), picked.id, begin_chat_turn.project)
    returning id into conv;
    if begin_chat_turn.with_context and begin_chat_turn.project is not null then
      perform public.set_chat_context(conv, true);
    end if;
  else
    update public.conversations c set model_id = picked.id, updated_at = now() where c.id = conv;
    if not found then raise exception 'That conversation no longer exists.'; end if;

    -- A reply is over well within five minutes; one still open after that was lost.
    update public.messages m set status = 'failed', error = 'The reply was lost before it finished.'
     where m.conversation_id = conv and m.status = 'streaming' and m.created_at < now() - interval '5 minutes';
    if exists (select 1 from public.messages m where m.conversation_id = conv and m.status = 'streaming') then
      raise exception 'A reply is still being written. Wait for it, or stop it.';
    end if;

    if body is null then
      select * into last from public.messages m where m.conversation_id = conv order by m.seq desc limit 1;
      if last.role is distinct from 'assistant' or last.status not in ('failed', 'refused') then
        raise exception 'Write a message first.';
      end if;
    end if;
  end if;

  if body is not null then
    insert into public.messages (conversation_id, role, content) values (conv, 'user', body);
  end if;
  insert into public.messages (conversation_id, role, model, status)
  values (conv, 'assistant', picked.id, 'streaming')
  returning id into reply;

  return jsonb_build_object(
    'conversation_id', conv,
    'message_id', reply,
    'model', to_jsonb(picked),
    'provider', to_jsonb(provider),
    'context', (select c.context from public.conversations c where c.id = conv),
    'history', (
      select jsonb_agg(jsonb_build_object('role', m.role, 'content', m.content) order by m.seq)
        from public.messages m
       where m.conversation_id = conv and m.content <> '' and m.status not in ('streaming', 'refused', 'failed')));
end $$;

revoke all on function public.begin_chat_turn(uuid, text, text, uuid, boolean) from public, anon;
revoke all on function public.organise_chat(uuid, uuid, text[]) from public, anon;
revoke all on function public.set_chat_context(uuid, boolean) from public, anon;
revoke all on function public.search_chats(text, uuid) from public, anon;
revoke all on function public.send_chat_as_spec(uuid, text, text) from public, anon;
grant execute on function public.begin_chat_turn(uuid, text, text, uuid, boolean) to authenticated;
grant execute on function public.organise_chat(uuid, uuid, text[]) to authenticated;
grant execute on function public.set_chat_context(uuid, boolean) to authenticated;
grant execute on function public.search_chats(text, uuid) to authenticated;
grant execute on function public.send_chat_as_spec(uuid, text, text) to authenticated;
