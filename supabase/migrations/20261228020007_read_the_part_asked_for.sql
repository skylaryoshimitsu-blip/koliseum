-- Reading an old chat now shows the places in it that are about what was asked,
-- instead of its end, and the first of them in full up to 8,000 characters.
-- Cutting every message at its start had hidden prices that were further down.

-- The part of a long text that is most about the words, or its start.
create function private.part_about(content text, words tsquery, room int)
returns text
language sql immutable set search_path = '' as $$
  select case when length(content) <= room then content else (
    select case when s > 1 then '(starts further in) … ' else '' end || substr(content, s, room)
             || case when s + room <= length(content) then '… (cut short)' else '' end
      from (select distinct least(g, length(content) - room + 1) as s
              from generate_series(1, length(content), greatest(room / 2, 1)) g) starts
     order by coalesce(ts_rank(to_tsvector('english', substr(content, s, room)), words), 0) desc, s limit 1) end
$$;

drop function public.chat_read_past_chat(uuid, uuid, bigint);

-- Parts of one saved chat: the places about the words, or with around, what was
-- said around that message. Its end when neither leads anywhere.
create function public.chat_read_past_chat(message uuid, chat uuid, around bigint default null, words text default null)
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
    with asked as (
      select q, bool_or(to_tsvector('english', c.title) @@ q) as named
        from public.conversations c,
             regexp_split_to_table(lower(left(coalesce(chat_read_past_chat.words, ''), 300)), '[\s,]+') w,
             plainto_tsquery('english', w) q
       where c.id = chat_read_past_chat.chat and numnode(q) > 0
       group by q limit 12
    ), terms as materialized (
      -- A word in the title says which chat, not where in it: only used when there is no other.
      select q from asked where not named or not exists (select 1 from asked where not named)
    ), lines as materialized (
      select m.seq, m.role, m.content, m.created_at, length(m.content) as size,
             to_tsvector('english', left(m.content, 100000)) as doc,
             row_number() over (order by m.seq) as n, percent_rank() over (order by m.seq) as late
        from public.messages m
       where m.conversation_id = chat_read_past_chat.chat and m.content <> ''
         and m.status not in ('streaming', 'refused', 'failed')
    ), weights as (
      select t.q, ln(1 + (select count(*) from lines)::numeric / (1 + count(l.seq)))::float as weight
        from terms t left join lines l on l.doc @@ t.q group by t.q
    ), places as (
      -- Rare words and many mentions count for more, and what was said later a little.
      select l.seq, row_number() over (order by sum(w.weight * (1 + 3 * ts_rank(l.doc, w.q))) * (1 + 0.3 * l.late) desc, l.seq desc) as nth
        from lines l join weights w on l.doc @@ w.q
       where chat_read_past_chat.around is null
       group by l.seq, l.late
    ), middle as (
      select coalesce((select n from lines where seq = chat_read_past_chat.around), (select max(n) from lines)) as n
    ), sized as (
      select l.*, coalesce(p.nth, abs(l.n - m.n) + 1) as nth
        from lines l cross join middle m left join places p on p.seq = l.seq
       where p.seq is not null or not exists (select 1 from places)
    ), fitting as (
      select *, sum(least(size, case when nth = 1 then 8000 else 2000 end)) over (order by nth, n desc) as total from sized
    ), kept as (select * from fitting where total <= 10000 or nth = 1)
    select jsonb_build_object(
      'id', c.id, 'title', c.title,
      'project', (select cp.name from public.chat_projects cp where cp.id = c.chat_project_id),
      'messages_in_all', (select count(*) from lines),
      'messages_about_it', (select nullif(count(*), 0) from places),
      'earlier', (select max(l.seq) from lines l where l.n < (select min(n) from kept)),
      'later', (select min(l.seq) from lines l where l.n > (select max(n) from kept)),
      'messages', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'at', k.seq, 'who', case k.role when 'user' then 'owner' else 'assistant' end,
                 'when', private.manila(k.created_at),
                 'text', private.part_about(k.content, (select string_agg(q::text, ' | ')::tsquery from terms),
                                            case when k.nth = 1 then 8000 else 2000 end))
               order by k.seq), '[]') from kept k))
      from public.conversations c where c.id = chat_read_past_chat.chat);
end $$;

revoke all on function private.part_about(text, tsquery, int), public.chat_read_past_chat(uuid, uuid, bigint, text)
  from public, anon, authenticated;
grant execute on function private.part_about(text, tsquery, int), public.chat_read_past_chat(uuid, uuid, bigint, text) to authenticated;
