-- A chat may use the web, once its switch is on. Never in a client's chats.

alter table public.conversations add column web boolean not null default false;

-- 'on', 'off', or 'never' for a chat that belongs to a client, whatever its
-- switch says: a chat can be moved to a client after it was switched on.
create function public.chat_web(conversation uuid)
returns text
language sql stable set search_path = '' as $$
  select case when private.chat_client(c.id, true) is not null then 'never' when c.web then 'on' else 'off' end
    from public.conversations c where c.id = chat_web.conversation;
$$;

create function public.set_chat_web(conversation uuid, allowed boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if set_chat_web.allowed and private.chat_client(set_chat_web.conversation, true) is not null then
    raise exception 'The web stays off in a client''s chats.';
  end if;
  update public.conversations c set web = set_chat_web.allowed where c.id = set_chat_web.conversation;
  if not found then raise exception 'That conversation no longer exists.'; end if;
end $$;

-- As before, plus the web: its switch, the one model that reads it, and the
-- client names that may not go into a question.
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
               'suggested', case c.kind when 'automation' then 'run' when 'approval' then c.decision
                                        when 'start' then 'start an agent' else c.kind end,
               'title', c.title, 'state', c.state) order by c.created_at), '[]')
        from (select * from public.chat_cards k where k.conversation_id = chat_lookup_start.conversation
               order by k.created_at desc limit 10) c),
    'web', public.chat_web(chat_lookup_start.conversation),
    'web_reader', (
      select jsonb_build_object('model', to_jsonb(m), 'provider', to_jsonb(p))
        from public.chat_models m join public.model_providers p on p.id = m.provider_id
       where m.id = 'claude-haiku-5-5' and public.chat_web(chat_lookup_start.conversation) = 'on'),
    'client_names', (
      select coalesce(jsonb_agg(distinct btrim(n.name)), '[]')
        from public.projects p cross join lateral (values (p.name), (p.client_name)) n (name)
       where p.kind = 'client' and btrim(n.name) <> ''));
$$;

revoke all on function public.chat_web(uuid), public.set_chat_web(uuid, boolean) from public, anon, authenticated;
grant execute on function public.chat_web(uuid), public.set_chat_web(uuid, boolean) to authenticated;
