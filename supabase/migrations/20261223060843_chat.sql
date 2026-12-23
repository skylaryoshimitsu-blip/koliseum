-- Phase 4, Step 1: chat.
--
-- Providers and models are data. Adding one that speaks a protocol the chat
-- function knows is a row in each table plus its key as a function secret; no
-- code, no deploy. Only the names of keys are stored here, never the keys.

-- Chat is stricter than the rest of the dashboard: the owner, signed in with
-- the second factor.
create function private.is_owner_verified()
returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_owner() and coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;
revoke all on function private.is_owner_verified() from public, anon;
grant execute on function private.is_owner_verified() to authenticated;

-- Providers and models ---------------------------------------------------
create table public.model_providers (
  id          text primary key,
  label       text not null,
  protocol    text not null check (protocol in ('anthropic', 'openai-responses', 'openai-chat')),
  base_url    text not null check (base_url ~ '^https://'),
  -- The suffix keeps a row from ever pointing at one of the database's own keys.
  secret_name text not null check (secret_name ~ '^[A-Z0-9_]+_API_KEY$'),
  created_at  timestamptz not null default now()
);

-- Prices are US dollars per million tokens.
create table public.chat_models (
  id                 text primary key,
  provider_id        text not null references public.model_providers (id),
  label              text not null,
  hint               text not null default '',
  input_price        numeric not null check (input_price >= 0),
  cached_input_price numeric not null check (cached_input_price >= 0),
  cache_write_price  numeric not null check (cache_write_price >= 0),
  output_price       numeric not null check (output_price >= 0),
  -- Some models charge more for the whole request once its input passes a size.
  long_input_from    integer,
  long_input_factor  numeric not null default 1,
  long_output_factor numeric not null default 1,
  max_output_tokens  integer not null default 16000 check (max_output_tokens > 0),
  -- Settings only this provider understands, sent with each request as they are.
  options            jsonb not null default '{}'::jsonb,
  enabled            boolean not null default true,
  sort               integer not null default 100
);

insert into public.model_providers (id, label, protocol, base_url, secret_name) values
  ('anthropic', 'Anthropic', 'anthropic', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY'),
  ('openai', 'OpenAI', 'openai-responses', 'https://api.openai.com/v1', 'OPENAI_API_KEY');

insert into public.chat_models
  (id, provider_id, label, hint, input_price, cached_input_price, cache_write_price, output_price,
   long_input_from, long_input_factor, long_output_factor, options, sort) values
  ('claude-opus-5-6', 'anthropic', 'Claude Opus 5.6', 'Best for most work',
   4, 0.20, 5, 20, null, 1, 1, '{"output_config": {"effort": "medium"}}', 10),
  ('claude-sonnet-5-6', 'anthropic', 'Claude Sonnet 5.6', 'Half the price of Opus',
   2, 0.10, 2.5, 10, null, 1, 1, '{"output_config": {"effort": "medium"}}', 20),
  ('claude-haiku-5-5', 'anthropic', 'Claude Haiku 5.5', 'Fast and cheapest',
   0.10, 0.01, 0.125, 0.50, 100001, 5, 5, '{"output_config": {"effort": "medium"}}', 30),
  ('claude-fable-5-2', 'anthropic', 'Claude Fable 5.2', 'Hardest problems, twice the price of Opus',
   8, 0.20, 10, 40, null, 1, 1, '{"output_config": {"effort": "high"}}', 40),
  ('gpt-6.3-astra', 'openai', 'GPT-6.3 Astra', 'OpenAI''s flagship',
   8, 0.40, 10, 40, 272001, 2, 1.5, '{}', 50),
  ('gpt-6.2-sol', 'openai', 'GPT-6.2 Sol', 'Balance of quality and price',
   2, 0.10, 2.5, 10, 272001, 2, 1.5, '{}', 60),
  ('gpt-6-luna', 'openai', 'GPT-6 Luna', 'Fast and cheapest',
   0.10, 0.01, 0.125, 0.50, 272001, 2, 1.5, '{}', 70);

insert into public.settings (key, value) values
  ('chat_monthly_cap_usd', '20'::jsonb),
  ('chat_default_model', '"claude-opus-5-6"'::jsonb);

-- Conversations ----------------------------------------------------------
create table public.conversations (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  -- The model picked last; each message records the one that wrote it.
  model_id   text references public.chat_models (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_updated_idx on public.conversations (updated_at desc);

create table public.messages (
  id                  uuid primary key default gen_random_uuid(),
  seq                 bigint generated always as identity,
  conversation_id     uuid not null references public.conversations (id) on delete cascade,
  role                text not null check (role in ('user', 'assistant')),
  content             text not null default '',
  -- Plain text, so history outlives the model list.
  model               text,
  status              text not null default 'complete'
                      check (status in ('streaming', 'complete', 'cut_off', 'stopped', 'refused', 'failed')),
  error               text,
  input_tokens        integer,
  cached_input_tokens integer,
  cache_write_tokens  integer,
  output_tokens       integer,
  cost_usd            numeric,
  -- True when the reply ended before the provider reported its token counts.
  cost_estimated      boolean not null default false,
  created_at          timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, seq);
create index messages_created_idx on public.messages (created_at) where role = 'assistant';
-- One reply at a time in a conversation, however fast Send is clicked.
create unique index messages_one_streaming on public.messages (conversation_id) where status = 'streaming';

alter table public.model_providers enable row level security;
alter table public.chat_models     enable row level security;
alter table public.conversations   enable row level security;
alter table public.messages        enable row level security;

create policy owner_read on public.model_providers for select to authenticated using ((select private.is_owner_verified()));
create policy owner_read on public.chat_models     for select to authenticated using ((select private.is_owner_verified()));
create policy owner_read on public.conversations   for select to authenticated using ((select private.is_owner_verified()));
create policy owner_read on public.messages        for select to authenticated using ((select private.is_owner_verified()));

-- What chat has cost since the 1st, Manila time.
create view public.chat_spend with (security_invoker = true) as
select coalesce(sum(m.cost_usd), 0) as month_usd
  from public.messages m
 where m.role = 'assistant'
   and m.created_at >= date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';

-- Turns ------------------------------------------------------------------
-- Everything that decides whether a message may be sent happens here, under
-- the caller's own sign-in: who they are, the monthly cap, the model. It saves
-- the message, opens an empty reply, and returns what the function needs to
-- fill it. A null content asks again after a reply that failed.
create function public.begin_chat_turn(conversation uuid, model text, content text)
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
    insert into public.conversations (title, model_id)
    values (left(split_part(body, E'\n', 1), 80), picked.id)
    returning id into conv;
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
    'history', (
      select jsonb_agg(jsonb_build_object('role', m.role, 'content', m.content) order by m.seq)
        from public.messages m
       where m.conversation_id = conv and m.content <> '' and m.status not in ('streaming', 'refused', 'failed')));
end $$;

-- Stop a reply. The function writing it notices within a couple of seconds.
create function public.stop_chat_reply(message uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.messages m set status = 'stopped'
   where m.id = stop_chat_reply.message and m.status = 'streaming';
end $$;

revoke all on function public.begin_chat_turn(uuid, text, text) from public, anon;
revoke all on function public.stop_chat_reply(uuid) from public, anon;
grant execute on function public.begin_chat_turn(uuid, text, text) to authenticated;
grant execute on function public.stop_chat_reply(uuid) to authenticated;
