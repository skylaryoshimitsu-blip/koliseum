-- The AI spend box, week by week: chats, the web, and agents.

-- What reading the web cost. It is part of cost_usd, not on top of it.
alter table public.messages add column web_usd numeric not null default 0;
alter table public.deleted_chat_costs add column web_usd numeric not null default 0;

-- Replies from before this column: the token counts are the chat model's alone, so
-- what they don't explain is the web. Long replies are priced differently and left out.
update public.messages m
   set web_usd = greatest(0, m.cost_usd - (m.input_tokens * d.input_price + m.cached_input_tokens * d.cached_input_price
                   + m.cache_write_tokens * d.cache_write_price + m.output_tokens * d.output_price) / 1e6)
  from public.chat_models d
 where d.id = m.model and not m.cost_estimated and m.lookups @> '[{"tool": "ask_web"}]'
   and (d.long_input_from is null or m.input_tokens + m.cached_input_tokens + m.cache_write_tokens < d.long_input_from);

-- As before, with the web on a line of its own.
create or replace view public.chat_spend_by_model with (security_invoker = true) as
  with month as (
    select * from (
      select m.model, m.cost_usd, m.web_usd, m.created_at from public.messages m where m.role = 'assistant'
      union all select x.model, x.cost_usd, x.web_usd, x.created_at from public.deleted_chat_costs x) s
     where s.cost_usd > 0
       and s.created_at >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila'
  )
  select coalesce(d.label, c.model) as model, sum(c.cost_usd - c.web_usd) as month_usd
    from month c left join public.chat_models d on d.id = c.model
   group by 1
  union all
  select 'Web', sum(c.web_usd) from month c having sum(c.web_usd) > 0;

-- This month, and those of the last five weeks in which something was spent. Weeks start
-- on Monday in Manila and are whole, so one can run into another month. A session has one
-- cost for all of it, which goes where the session started.
create view public.spend_by_period with (security_invoker = true) as
  with spent as (
    select m.created_at as at, m.cost_usd - m.web_usd as chats, m.web_usd as web, 0::numeric as agents
      from public.messages m where m.role = 'assistant' and m.cost_usd > 0
    union all
    select d.created_at, d.cost_usd - d.web_usd, d.web_usd, 0 from public.deleted_chat_costs d
    union all
    select min(r.started_at), 0, 0, max(r.cost_usd) from public.runs r
     where r.kind = 'agent_session' group by r.claude_session_id having max(r.cost_usd) > 0
  )
  select p.period, p.starts, sum(s.chats) as chats_usd, sum(s.web) as web_usd, sum(s.agents) as agents_usd
    from spent s
    cross join lateral (values
      ('week', date_trunc('week', s.at at time zone 'Asia/Manila')::date),
      ('month', date_trunc('month', s.at at time zone 'Asia/Manila')::date)) p (period, starts)
   where p.starts >= case p.period
           when 'week' then date_trunc('week', now() at time zone 'Asia/Manila')::date - 28
           else date_trunc('month', now() at time zone 'Asia/Manila')::date end
   group by 1, 2;
revoke all on public.spend_by_period from anon, authenticated;
grant select on public.spend_by_period to authenticated;

-- As before, keeping what the web cost.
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
  insert into public.deleted_chat_costs (model, cost_usd, web_usd, created_at)
    select m.model, m.cost_usd, m.web_usd, m.created_at from public.messages m
     where m.conversation_id = delete_chat.chat and m.role = 'assistant' and m.cost_usd > 0;
  delete from public.conversations c where c.id = delete_chat.chat;
  return array(select f from unnest(files) as f where not private.file_needed(f));
end $$;
