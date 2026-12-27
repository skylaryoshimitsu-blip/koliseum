-- Memory in chat: a reply can look through the saved chats, and read one.
-- Both only read, and only for the signed-in owner.

-- Finds the messages with a word in them. Not while one is still being written.
create index messages_words_idx on public.messages
  using gin (to_tsvector('english', left(content, 100000)))
  where status not in ('streaming', 'refused', 'failed');

-- The client a chat belongs to, by the project it is linked to or the name of
-- the chat project it is in, and with by_title by its own title too, for one not
-- filed yet. Null for your own.
create function private.chat_client(chat uuid, by_title boolean)
returns text
language sql stable set search_path = '' as $$
  select k.name
    from public.conversations c
    left join public.chat_projects cp on cp.id = c.chat_project_id
    cross join lateral (select lower(concat_ws(' ', cp.name, case when chat_client.by_title then c.title end)) as named) n
    join public.projects k on k.kind = 'client'
     and (k.id = c.project_id or strpos(n.named, lower(k.name)) > 0
          or (btrim(k.client_name) <> '' and strpos(n.named, lower(btrim(k.client_name))) > 0))
   where c.id = chat_client.chat
   order by k.name limit 1;
$$;

-- The chats that fit the words best, with where in them the words are. A word
-- few chats have counts for more, and so do the title and the chat project.
-- A client's chats are only looked through from a chat in that client's project.
-- message: the reply being written. Security definer, with the owner checked
-- first: under row-level security the search would not use the index.
create function public.chat_read_past_chats(message uuid, words text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  here   public.conversations;
  inside text;
  answer jsonb;
begin
  perform private.require_owner();
  select c.* into here from public.messages m join public.conversations c on c.id = m.conversation_id
   where m.id = chat_read_past_chats.message;
  if not found then raise exception 'That chat no longer exists.'; end if;
  inside := private.chat_client(here.id, false);

  with terms as materialized (
    select plainto_tsquery('english', w) as q, row_number() over () as k
      from regexp_split_to_table(lower(left(coalesce(chat_read_past_chats.words, ''), 300)), '[\s,]+') w
     where numnode(plainto_tsquery('english', w)) > 0
     group by 1 limit 12
  ), chats as materialized (
    select c.id, c.title, c.updated_at, cp.name as project, c.chat_project_id = here.chat_project_id as beside,
           to_tsvector('english', concat_ws(' ', c.title, cp.name)) as named
      from public.conversations c left join public.chat_projects cp on cp.id = c.chat_project_id
     where c.id <> here.id
  ), said as materialized (
    select t.k, m.id, m.conversation_id as chat, length(m.content) as size, m.created_at
      from terms t join public.messages m
        on to_tsvector('english', left(m.content, 100000)) @@ t.q and m.status not in ('streaming', 'refused', 'failed')
  ), titled as (
    select t.k, c.id as chat from terms t join chats c on c.named @@ t.q
  ), weights as (
    select k, ln(1 + (select count(*) from chats)::numeric / (1 + count(distinct chat))) as weight
      from (select k, chat from said union all select k, chat from titled) x group by k
  ), moments as (
    select s.id, s.chat, sum(w.weight) * (1 + 1 / ln(20 + s.size)) as score,
           row_number() over (partition by s.chat order by sum(w.weight) * (1 + 1 / ln(20 + s.size)) desc, s.created_at desc) as n
      from said s join weights w using (k) group by s.id, s.chat, s.size, s.created_at
  ), ranked as (
    select c.*, private.chat_client(c.id, true) as client,
           (coalesce(m.score, 0) + 0.7 * coalesce(t.score, 0)) * case when c.beside then 1.25 else 1 end as score
      from chats c
      left join moments m on m.chat = c.id and m.n = 1
      left join (select t.chat, sum(w.weight) as score from titled t join weights w using (k) group by 1) t on t.chat = c.id
     where m.id is not null or t.chat is not null
  ), best as (
    select *, row_number() over (order by score desc, updated_at desc) as place
      from ranked where client is null or client is not distinct from inside
     order by place limit 25
  )
  select jsonb_build_object(
    'chats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', b.id, 'title', b.title, 'project', b.project, 'last_used', private.manila(b.updated_at),
               'found', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'at', p.seq, 'who', case p.role when 'user' then 'owner' else 'assistant' end,
                          'when', private.manila(p.created_at),
                          'text', ts_headline('english', left(p.content, 100000), (select string_agg(q::text, ' | ')::tsquery from terms),
                                    'StartSel="", StopSel="", MaxFragments=2, MinWords=15, MaxWords=40, FragmentDelimiter=" … "'))
                        order by m.n), '[]')
                   from moments m join public.messages p on p.id = m.id where m.chat = b.id and m.n <= 3))
             order by b.place) from best b where b.place <= 8), '[]'),
    -- By name only: the right one can hide here when the words were off.
    'also', (select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'last_used', private.manila(b.updated_at)) order by b.place)
               from best b where b.place > 8),
    -- Only named when its chats would have been among the best.
    'left_out', (
      select jsonb_agg(distinct r.client) from (select * from ranked order by score desc, updated_at desc limit 8) r
       where r.client is not null and r.client is distinct from inside))
    into answer;
  return jsonb_strip_nulls(answer);
end $$;

-- Part of one saved chat: what was said around one message, or its end.
create function public.chat_read_past_chat(message uuid, chat uuid, around bigint default null)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  here   uuid;
  client text := private.chat_client(chat_read_past_chat.chat, true);
begin
  perform private.require_owner();
  select m.conversation_id into here from public.messages m where m.id = chat_read_past_chat.message;
  if here is null or not exists (select 1 from public.conversations c where c.id = chat_read_past_chat.chat) then
    raise exception 'There is no saved chat with that id. Use an id from past_chats.';
  end if;
  if client is not null and client is distinct from private.chat_client(here, false) then
    raise exception 'That chat is about the client %. It can only be read from a chat in that client''s chat project.', client;
  end if;
  return (
    with lines as (
      select m.seq, m.role, m.content, m.created_at, row_number() over (order by m.seq) as n
        from public.messages m
       where m.conversation_id = chat_read_past_chat.chat and m.content <> ''
         and m.status not in ('streaming', 'refused', 'failed')
    ), middle as (
      select coalesce((select n from lines where seq = chat_read_past_chat.around), (select max(n) from lines)) as n
    ), sized as (
      select l.*, abs(l.n - m.n) as away, left(l.content, case when l.n = m.n then 8000 else 3000 end) as shown
        from lines l cross join middle m
    ), fitting as (
      select *, sum(length(shown)) over (order by away, n desc) as total from sized
    ), kept as (select * from fitting where total <= 14000 or away = 0)
    select jsonb_build_object(
      'id', c.id, 'title', c.title,
      'project', (select cp.name from public.chat_projects cp where cp.id = c.chat_project_id),
      'messages_in_all', (select count(*) from lines),
      'earlier', (select max(l.seq) from lines l where l.n < (select min(n) from kept)),
      'later', (select min(l.seq) from lines l where l.n > (select max(n) from kept)),
      'messages', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'at', k.seq, 'who', case k.role when 'user' then 'owner' else 'assistant' end,
                 'when', private.manila(k.created_at),
                 'text', k.shown || case when length(k.content) > length(k.shown) then '… (cut short)' else '' end)
               order by k.seq), '[]') from kept k))
      from public.conversations c where c.id = chat_read_past_chat.chat);
end $$;

revoke all on function private.chat_client(uuid, boolean), public.chat_read_past_chats(uuid, text),
  public.chat_read_past_chat(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function private.chat_client(uuid, boolean), public.chat_read_past_chats(uuid, text), public.chat_read_past_chat(uuid, uuid, bigint) to authenticated;
