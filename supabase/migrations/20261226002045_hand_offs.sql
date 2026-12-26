-- Hand-offs: a zip goes into a chat, its files go with the task, and one tap on
-- the plan both approves it and starts the agent.

-- A zip is kept as it is, for the agent. The model is told what is inside.
update storage.buckets
   set allowed_mime_types = array['image/png', 'image/jpeg', 'application/pdf', 'text/plain', 'application/zip']
 where id = 'chat-files';
alter table public.message_files drop constraint message_files_kind_check;
alter table public.message_files add constraint message_files_kind_check check (kind in ('image', 'pdf', 'text', 'zip'));

-- As before, plus zips, which every model can be told about.
create or replace function private.attach_files(message uuid, conversation uuid, files jsonb, model public.chat_models)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  file   record;
  stored record;
  total  record;
begin
  if jsonb_array_length(files) > 5 then raise exception 'Attach up to 5 files to a message.'; end if;
  for file in select f.value ->> 'path' as path, left(btrim(f.value ->> 'name'), 200) as name, f.ordinality as n
                from jsonb_array_elements(files) with ordinality as f loop
    select case when t.type like 'image/%' then 'image' when t.type = 'application/pdf' then 'pdf'
                when t.type = 'application/zip' then 'zip' else 'text' end as kind, t.size
      into stored
      from (select o.metadata ->> 'mimetype' as type, (o.metadata ->> 'size')::integer as size
              from storage.objects o where o.bucket_id = 'chat-files' and o.name = file.path) as t;
    if not found or coalesce(file.name, '') = '' then raise exception 'A file did not upload. Remove it and attach it again.'; end if;
    if stored.kind in ('image', 'pdf') and stored.kind <> all (model.files) then
      raise exception '% cannot read %. Pick another model, or remove the file.', model.label,
        case stored.kind when 'pdf' then 'PDFs' else 'images' end;
    end if;
    if stored.kind = 'text' and stored.size > 200000 then
      raise exception '% is too long. A text file can be up to 200 KB.', file.name;
    end if;
    insert into public.message_files (message_id, conversation_id, position, name, kind, size, path)
    values (message, conversation, file.n, file.name, stored.kind, stored.size, file.path);
  end loop;
  -- Every message sends the whole chat again, files included.
  select count(*) as n, sum(f.size) as size into total
    from public.message_files f where f.conversation_id = attach_files.conversation;
  if total.n > 20 or total.size > 10485760 then
    raise exception 'A chat can hold 20 files and 10 MB. Start a new chat for more.';
  end if;
end $$;

-- The files in a chat before one of its replies: what a task made from it takes along.
create function private.files_before(message uuid) returns setof public.message_files
language sql stable set search_path = '' as $$
  select f.* from public.messages r
    join public.messages m on m.conversation_id = r.conversation_id and m.seq < r.seq
    join public.message_files f on f.message_id = m.id
   where r.id = files_before.message order by m.seq, f.position;
$$;
revoke all on function private.files_before(uuid) from public, anon;
grant execute on function private.files_before(uuid) to authenticated;

-- Written down when the task is made, so deleting the chat does not lose them.
create table public.task_files (
  task_id  uuid not null references public.tasks (id) on delete cascade,
  position integer not null,
  name     text not null,
  size     integer not null,
  -- Its name in the chat-files bucket.
  path     text not null,
  primary key (task_id, position)
);
create index task_files_path_idx on public.task_files (path);
alter table public.task_files enable row level security;
create policy owner_read on public.task_files for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.task_files from anon, authenticated;
grant select on public.task_files to authenticated;

-- A task that is not finished still needs its files.
create function private.file_needed(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.message_files f where f.path = file_needed.path)
      or exists (select 1 from public.task_files f join public.tasks t on t.id = f.task_id
                  where f.path = file_needed.path and t.status not in ('done', 'cancelled'));
$$;
revoke all on function private.file_needed(text) from public, anon;
grant execute on function private.file_needed(text) to authenticated;

drop policy chat_files_delete on storage.objects;
create policy chat_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chat-files' and (select private.is_owner_verified()) and not private.file_needed(name));

-- As before, but the names returned leave out files a task still needs.
create or replace function public.delete_chat(chat uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  files text[];
begin
  perform private.require_owner();
  perform 1 from public.conversations c where c.id = delete_chat.chat for update;
  if not found then raise exception 'That chat no longer exists.'; end if;
  if exists (select 1 from public.messages m where m.conversation_id = delete_chat.chat
              and m.status = 'streaming' and m.created_at > now() - interval '5 minutes') then
    raise exception 'A reply is still being written. Wait for it, or stop it.';
  end if;
  select coalesce(array_agg(f.path), '{}') into files from public.message_files f where f.conversation_id = delete_chat.chat;
  insert into public.deleted_chat_costs (model, cost_usd, created_at)
    select m.model, m.cost_usd, m.created_at from public.messages m
     where m.conversation_id = delete_chat.chat and m.role = 'assistant' and m.cost_usd > 0;
  delete from public.conversations c where c.id = delete_chat.chat;
  return array(select f from unnest(files) as f where not private.file_needed(f));
end $$;

-- As before, and the task keeps the chat's files.
create or replace function public.send_chat_as_spec(message uuid, title text, spec text, project uuid default null)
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
  insert into public.task_files (task_id, position, name, size, path)
    select task, row_number() over (), f.name, f.size, f.path
      from private.files_before(send_chat_as_spec.message) f;
  insert into public.approvals (gate_type, title, detail, task_id) values ('spec', heading, body, task);
end $$;

-- As before, plus: a task's card can approve its spec and start the agent, all or nothing.
drop function public.confirm_chat_action(uuid);
create function public.confirm_chat_action(action uuid, start boolean default false)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  card    public.chat_actions;
  started uuid;
  agent   uuid;
  gate    uuid;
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
    if confirm_chat_action.start then
      select a.id into strict gate from public.approvals a join public.tasks t on t.id = a.task_id
       where t.message_id = card.message_id and a.decision = 'pending';
      perform public.decide_approval(gate, 'approved', 'web');
      agent := public.start_agent(gate);
    end if;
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
revoke all on function public.confirm_chat_action(uuid, boolean) from public, anon;
grant execute on function public.confirm_chat_action(uuid, boolean) to authenticated;

-- On Home, one tap approves and starts any task whose project agents work in.
create or replace function public.approve_agent_job(approval uuid)
returns void
language plpgsql set search_path = '' as $$
begin
  perform private.require_owner();
  if not exists (select 1 from public.approvals a where a.id = approve_agent_job.approval
                  and a.gate_type = 'spec' and a.task_id is not null and a.decision = 'pending') then
    raise exception 'That job is no longer waiting.';
  end if;
  perform public.decide_approval(approve_agent_job.approval, 'approved', 'web');
  perform public.start_agent(approve_agent_job.approval);
end $$;

-- What the page needs to offer that: where an agent would work on each waiting spec.
create view public.spec_agents with (security_invoker = true) as
  select a.id as approval_id, private.agent_repo(t.project_id) as agent_repo
    from public.approvals a join public.tasks t on t.id = a.task_id
   where a.gate_type = 'spec' and a.decision = 'pending';
revoke all on public.spec_agents from anon, authenticated;
grant select on public.spec_agents to authenticated;

-- As before, plus: a task's card knows its repo, and lists the files that go with it.
create or replace view public.chat_cards with (security_invoker = true) as
select c.id, m.conversation_id, c.message_id, c.kind, c.state, c.decision, c.created_at, c.settled_at,
       coalesce(c.title, a.title, u.name) as title,
       coalesce(c.spec, a.detail) as detail,
       coalesce(p.name, n.repo) as project,
       a.gate_type, a.decision as approval_decision,
       u.enabled as automation_on, u.notify,
       w.status as run_status, coalesce(w.summary, g.summary) as run_summary,
       case when c.kind in ('start', 'task') then coalesce(g.repo, private.agent_repo(p.id)) end as agent_repo,
       g.progress as agent_progress, g.error as agent_error, g.session_url, g.prs, c.approval_id,
       coalesce(p.kind = 'client', false) as client,
       case when c.kind = 'task' then array(select f.name from private.files_before(c.message_id) f) else '{}' end as files
  from public.chat_actions c
  join public.messages m on m.id = c.message_id
  left join public.approvals a on a.id = c.approval_id
  left join public.tasks t on t.id = a.task_id
  left join public.runs n on n.id = a.run_id
  left join lateral (select r.project_id from public.resources r
                      where r.provider = 'github' and r.name = n.repo order by r.archived limit 1) r on true
  left join public.projects p on p.id = coalesce(c.project_id, t.project_id, r.project_id)
  left join public.automations u on u.id = c.automation_id
  left join public.runs w on w.id = c.run_id
  left join public.agent_work g on g.id = c.start_id;

-- As before, and the model is told whether an agent can start and which files go along.
create or replace function public.chat_suggest_task(message uuid, title text, spec text, project text default null)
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
  return jsonb_build_object(
    'card', case when private.agent_repo(target) is null then 'shown under your reply, waiting for Confirm'
                 else 'shown under your reply, waiting for Approve and start' end,
    'task', heading, 'project', (select p.name from public.projects p where p.id = target),
    'agent_works_in', private.agent_repo(target),
    'files_the_agent_gets', array(select f.name from private.files_before(chat_suggest_task.message) f));
end $$;

-- As before, plus the task's files, for agent-start to make links to.
create or replace function public.claim_agent_start(start uuid)
returns jsonb
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.agent_starts s set state = 'starting'
     where s.id = claim_agent_start.start and s.state = 'queued' and s.created_at > now() - interval '5 minutes'
    returning s.approval_id, s.repo, s.changes, s.pull_url)
  select jsonb_build_object('repo', c.repo, 'title', a.title, 'spec', a.detail, 'changes', c.changes, 'pull_url', c.pull_url,
                            'client', coalesce(p.kind = 'client', true), 'setup', u.key,
                            'files', coalesce((select jsonb_agg(jsonb_build_object('name', f.name, 'size', f.size, 'path', f.path) order by f.position)
                                                 from public.task_files f where f.task_id = t.id), '[]'))
    from claimed c
    join public.approvals a on a.id = c.approval_id
    left join public.tasks t on t.id = a.task_id
    left join public.projects p on p.id = t.project_id
    left join public.agents g on g.id = t.agent_id
    left join public.agent_setups u on u.id = g.setup_id;
$$;

-- Agents may work in all of the owner's own projects: each one that had no repo on
-- the list gets the repo it used last. Clients' projects are not touched.
update public.settings s
   set value = s.value || added.repos, updated_at = now()
  from (select coalesce(jsonb_agg(pick.name order by pick.name), '[]') as repos
          from public.projects p
          cross join lateral (
            select r.name from public.resources r
             where r.project_id = p.id and r.provider = 'github' and not r.archived
             order by r.last_activity_at desc nulls last, r.name limit 1) pick
         where p.kind <> 'client' and private.agent_repo(p.id) is null) added
 where s.key = 'agent_repos';
