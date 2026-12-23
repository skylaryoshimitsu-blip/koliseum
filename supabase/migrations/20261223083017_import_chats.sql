-- Phase 4, Step 4: chats brought over from Claude and ChatGPT exports.

alter table public.conversations
  add column source      text not null default 'koliseum' check (source in ('koliseum', 'claude', 'chatgpt')),
  -- The provider's own id, so importing the same export again adds nothing twice.
  add column external_id text,
  add constraint conversations_source_key unique (source, external_id);

-- Adds a batch of chats, oldest message first in each. One already here is left
-- as it is. Imported replies have no cost, so they never count towards the cap.
create function public.import_chats(source text, chats jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  added integer;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if import_chats.source is null or import_chats.source not in ('claude', 'chatgpt') then
    raise exception 'Only Claude and ChatGPT exports can be imported.';
  end if;
  -- The free plan stops all writes at 500 MB, which would stop the whole engine.
  if pg_database_size(current_database()) > 400 * 1024 * 1024 then
    raise exception 'The database is nearly full, so the import stopped. Chats already imported are safe.';
  end if;

  with incoming as (
    select distinct on (c ->> 'id') c from jsonb_array_elements(import_chats.chats) as c
  ), saved as (
    insert into public.conversations (source, external_id, title, created_at, updated_at)
    select import_chats.source, c ->> 'id', left(c ->> 'title', 200), (c ->> 'created_at')::timestamptz, (c ->> 'updated_at')::timestamptz
      from incoming
        on conflict on constraint conversations_source_key do nothing
    returning conversations.id, conversations.external_id
  ), written as (
    insert into public.messages (conversation_id, role, content, model, created_at)
    select s.id, m ->> 'role', m ->> 'content', m ->> 'model', (m ->> 'created_at')::timestamptz
      from saved s
      join incoming on c ->> 'id' = s.external_id
     cross join jsonb_array_elements(c -> 'messages') with ordinality as t (m, n)
     order by s.id, n
  )
  select count(*) into added from saved;
  return added;
end $$;
revoke all on function public.import_chats(text, jsonb) from public, anon;
grant execute on function public.import_chats(text, jsonb) to authenticated;

-- The list also says where a chat came from. Otherwise as before.
drop function public.search_chats(text, uuid);
create function public.search_chats(query text default null, project uuid default null)
returns table (id uuid, title text, source text, model_id text, project_id uuid, tags text[], updated_at timestamptz, snippet text)
language sql stable set search_path = '' as $$
  with words as (
    select w, n from regexp_split_to_table(lower(btrim(coalesce(search_chats.query, ''))), '\s+') with ordinality as s (w, n) where w <> ''
  )
  select c.id, c.title, c.source, c.model_id, c.project_id, c.tags, c.updated_at,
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
revoke all on function public.search_chats(text, uuid) from public, anon;
grant execute on function public.search_chats(text, uuid) to authenticated;

-- A task whose spec is turned down is not open any more, wherever that happens:
-- the dashboard or Discord.
create function private.cancel_rejected_task()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set status = 'cancelled' where id = new.task_id and status = 'open';
  return null;
end $$;
revoke all on function private.cancel_rejected_task() from public, anon, authenticated;
create trigger approvals_rejected after update of decision on public.approvals
  for each row when (new.decision = 'rejected' and new.gate_type = 'spec' and new.task_id is not null)
  execute function private.cancel_rejected_task();

update public.tasks t set status = 'cancelled'
  from public.approvals a
 where a.task_id = t.id and a.decision = 'rejected' and a.gate_type = 'spec' and t.status = 'open';
