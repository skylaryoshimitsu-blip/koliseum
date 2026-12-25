-- Being the owner takes both sign-in steps: the email (or password) and the
-- authenticator code. The first tables and three actions checked only who was signed
-- in; they all ask this function, so the rule changes here and nowhere else.
create or replace function private.is_owner() returns boolean
  language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2' and exists (
    select 1 from public.settings s
     where s.key = 'owner_user_id' and s.value #>> '{}' = auth.uid()::text
  );
$$;

-- For the AI spend card on Home. Months start at midnight in Manila.
create view public.chat_spend_by_model with (security_invoker = true) as
  select coalesce(d.label, m.model) as model, sum(m.cost_usd) as month_usd
    from public.messages m
    left join public.chat_models d on d.id = m.model
   where m.role = 'assistant' and m.cost_usd > 0
     and m.created_at >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila'
   group by 1;

-- A session that works in two repos has two runs. Its cost covers the whole session, so
-- it counts once. `priced` is how many sessions have a cost at all.
create view public.agent_spend with (security_invoker = true) as
  select coalesce(sum(s.cost), 0) as month_usd, count(*) as sessions, count(s.cost) as priced
    from (select max(r.cost_usd) as cost from public.runs r
           where r.kind = 'agent_session'
           group by r.claude_session_id
          having min(r.started_at) >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila') s;

revoke all on public.chat_spend_by_model, public.agent_spend from anon, authenticated;
grant select on public.chat_spend_by_model, public.agent_spend to authenticated;
