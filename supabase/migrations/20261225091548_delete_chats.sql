-- Deleting a chat for good. What it cost stays in the month's spend, or deleting
-- chats would get around the monthly limit.

create table public.deleted_chat_costs (
  id         uuid primary key default gen_random_uuid(),
  model      text,
  cost_usd   numeric not null,
  created_at timestamptz not null
);
alter table public.deleted_chat_costs enable row level security;
create policy owner_read on public.deleted_chat_costs for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.deleted_chat_costs from anon, authenticated;
grant select on public.deleted_chat_costs to authenticated;

-- Both as before, with the deleted chats' costs added.
create or replace view public.chat_spend with (security_invoker = true) as
  select coalesce(sum(c.cost_usd), 0) as month_usd
    from (select m.cost_usd, m.created_at from public.messages m where m.role = 'assistant'
          union all select d.cost_usd, d.created_at from public.deleted_chat_costs d) c
   where c.created_at >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';

create or replace view public.chat_spend_by_model with (security_invoker = true) as
  select coalesce(d.label, c.model) as model, sum(c.cost_usd) as month_usd
    from (select m.model, m.cost_usd, m.created_at from public.messages m where m.role = 'assistant'
          union all select x.model, x.cost_usd, x.created_at from public.deleted_chat_costs x) c
    left join public.chat_models d on d.id = c.model
   where c.cost_usd > 0
     and c.created_at >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila'
   group by 1;

-- Deletes a chat and returns the names of its files, for the app to delete too.
-- Tasks and approvals that came from it stay.
create function public.delete_chat(chat uuid) returns text[]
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
  return files;
end $$;
revoke all on function public.delete_chat(uuid) from public, anon;
grant execute on function public.delete_chat(uuid) to authenticated;

-- A file can go once no message has it.
create policy chat_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chat-files' and (select private.is_owner_verified())
         and not exists (select 1 from public.message_files f where f.path = objects.name));

-- The name on the hands-on time in reports, also in the ones already made.
update public.runs set output = replace(output, 'Hands-on (Golden)', 'Hands-on (Tahj)') where output like '%Hands-on (Golden)%';
