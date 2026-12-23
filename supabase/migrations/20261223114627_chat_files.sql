-- Phase 4.5, Step 3: files and screenshots in chat.
--
-- The page uploads a file straight to a private bucket, then names it when it
-- sends the message. Only the owner, signed in with the second factor, can add
-- or read one. What a file is and how big it is come from storage, not from
-- what the page says.

-- What a model can read besides text. A new model starts with text only; text
-- files go to it as part of the message, so every model can read those.
alter table public.chat_models
  add column files text[] not null default '{}' check (files <@ array['image', 'pdf']);
update public.chat_models set files = '{image,pdf}' where provider_id in ('anthropic', 'openai');

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-files', 'chat-files', false, 5242880, array['image/png', 'image/jpeg', 'application/pdf', 'text/plain']);
create policy chat_files_read on storage.objects for select to authenticated
  using (bucket_id = 'chat-files' and (select private.is_owner_verified()));
create policy chat_files_add on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-files' and (select private.is_owner_verified()));

create table public.message_files (
  id              uuid primary key default gen_random_uuid(),
  message_id      uuid not null references public.messages (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  position        integer not null,
  name            text not null,
  kind            text not null check (kind in ('image', 'pdf', 'text')),
  size            integer not null,
  -- Its name in the chat-files bucket.
  path            text not null unique
);
create index message_files_message_idx on public.message_files (message_id);
create index message_files_conversation_idx on public.message_files (conversation_id);
alter table public.message_files enable row level security;
create policy owner_read on public.message_files for select to authenticated
  using ((select private.is_owner_verified()));
revoke all on public.message_files from anon, authenticated;
grant select on public.message_files to authenticated;

-- Files a message's uploads with it, in order.
create function private.attach_files(message uuid, conversation uuid, files jsonb, model public.chat_models)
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
    select case when t.type like 'image/%' then 'image' when t.type = 'application/pdf' then 'pdf' else 'text' end as kind, t.size
      into stored
      from (select o.metadata ->> 'mimetype' as type, (o.metadata ->> 'size')::integer as size
              from storage.objects o where o.bucket_id = 'chat-files' and o.name = file.path) as t;
    if not found or coalesce(file.name, '') = '' then raise exception 'A file did not upload. Remove it and attach it again.'; end if;
    if stored.kind <> 'text' and stored.kind <> all (model.files) then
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
revoke all on function private.attach_files(uuid, uuid, jsonb, public.chat_models) from public, anon, authenticated;

-- As before, plus: a message can carry files, with or without text.
drop function public.begin_chat_turn(uuid, text, text, uuid, boolean);
create function public.begin_chat_turn(
  conversation uuid, model text, content text, project uuid default null, with_context boolean default false,
  files jsonb default '[]')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  conv     uuid := begin_chat_turn.conversation;
  body     text := coalesce(btrim(begin_chat_turn.content), '');
  attached jsonb := case when jsonb_typeof(begin_chat_turn.files) = 'array' then begin_chat_turn.files else '[]' end;
  empty    boolean := body = '' and attached = '[]';
  picked   public.chat_models;
  provider public.model_providers;
  cap      numeric;
  spent    numeric;
  asked    uuid;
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
    if empty then raise exception 'Write a message first.'; end if;
    insert into public.conversations (title, model_id, project_id)
    values (left(coalesce(nullif(split_part(body, E'\n', 1), ''), attached -> 0 ->> 'name', 'New chat'), 80), picked.id, begin_chat_turn.project)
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

    if empty then
      select * into last from public.messages m where m.conversation_id = conv order by m.seq desc limit 1;
      if last.role is distinct from 'assistant' or last.status not in ('failed', 'refused') then
        raise exception 'Write a message first.';
      end if;
    end if;
  end if;

  if not empty then
    insert into public.messages (conversation_id, role, content) values (conv, 'user', body) returning id into asked;
    perform private.attach_files(asked, conv, attached, picked);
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
      select jsonb_agg(jsonb_build_object('role', m.role, 'content', m.content, 'files', f.list) order by m.seq)
        from public.messages m
        cross join lateral (
          select coalesce(jsonb_agg(jsonb_build_object('path', a.path, 'name', a.name, 'kind', a.kind) order by a.position), '[]') as list
            from public.message_files a where a.message_id = m.id) f
       where m.conversation_id = conv and (m.content <> '' or f.list <> '[]')
         and m.status not in ('streaming', 'refused', 'failed')));
end $$;
revoke all on function public.begin_chat_turn(uuid, text, text, uuid, boolean, jsonb) from public, anon;
grant execute on function public.begin_chat_turn(uuid, text, text, uuid, boolean, jsonb) to authenticated;
