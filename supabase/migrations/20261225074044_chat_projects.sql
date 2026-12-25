-- Projects of their own for chats, made in Chat. They are apart from the
-- projects table, which holds what is built and deployed; a chat can still be
-- linked to one of those for its context and specs.

create table public.chat_projects (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (name = btrim(name) and length(name) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index chat_projects_name_key on public.chat_projects (lower(name));
alter table public.chat_projects enable row level security;
create policy owner_read on public.chat_projects for select to authenticated using ((select private.is_owner_verified()));

alter table public.conversations
  add column chat_project_id uuid references public.chat_projects (id) on delete set null;
create index conversations_chat_project_idx on public.conversations (chat_project_id);

-- Makes a project, or renames the one given.
create function public.save_chat_project(name text, project uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  tidy  text := btrim(regexp_replace(save_chat_project.name, '\s+', ' ', 'g'));
  saved uuid;
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if coalesce(length(tidy), 0) not between 1 and 60 then
    raise exception 'Give the project a name of up to 60 characters.';
  end if;
  if save_chat_project.project is null then
    insert into public.chat_projects (name) values (tidy) returning id into saved;
  else
    update public.chat_projects p set name = tidy where p.id = save_chat_project.project returning p.id into saved;
    if saved is null then raise exception 'That project no longer exists.'; end if;
  end if;
  return saved;
exception when unique_violation then
  raise exception 'You already have a project called %.', tidy;
end $$;

-- Its chats stay, without a project.
create function public.delete_chat_project(project uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  delete from public.chat_projects p where p.id = delete_chat_project.project;
end $$;

-- Puts chats in a project, or in none. Their dates stay as they are.
create function public.move_chats(chats uuid[], project uuid default null)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.conversations c set chat_project_id = move_chats.project where c.id = any (move_chats.chats);
exception when foreign_key_violation then
  raise exception 'That project no longer exists.';
end $$;

-- As before, and it returns each chat's project and searches that name too.
drop function public.search_chats(text, uuid);
create function public.search_chats(query text default null, project uuid default null)
returns table (id uuid, title text, source text, model_id text, project_id uuid, chat_project_id uuid, tags text[], updated_at timestamptz, snippet text)
language sql stable set search_path = '' as $$
  with words as (
    select w, n from regexp_split_to_table(lower(btrim(coalesce(search_chats.query, ''))), '\s+') with ordinality as s (w, n) where w <> ''
  )
  select c.id, c.title, c.source, c.model_id, c.project_id, c.chat_project_id, c.tags, c.updated_at,
         (select regexp_replace(substr(m.content, greatest(1, strpos(lower(m.content), f.w) - 40), 140), '\s+', ' ', 'g')
            from public.messages m, words f
           where f.n = 1 and m.conversation_id = c.id and strpos(lower(m.content), f.w) > 0
           order by m.seq limit 1)
    from public.conversations c
    left join public.projects p on p.id = c.project_id
    left join public.chat_projects cp on cp.id = c.chat_project_id
   where (search_chats.project is null or c.project_id = search_chats.project)
     and not exists (
       select 1 from words
        where not case when w like '#_%' then replace(substr(w, 2), '-', ' ') = any (select replace(t, '-', ' ') from unnest(c.tags) as t)
              else strpos(lower(concat_ws(' ', c.title, p.name, cp.name, array_to_string(c.tags, ' '))), w) > 0
                or exists (select 1 from public.messages m where m.conversation_id = c.id and strpos(lower(m.content), w) > 0)
              end)
   order by c.updated_at desc
   limit 200;
$$;

revoke all on function public.save_chat_project(text, uuid), public.delete_chat_project(uuid),
  public.move_chats(uuid[], uuid), public.search_chats(text, uuid) from public, anon;
grant execute on function public.save_chat_project(text, uuid), public.delete_chat_project(uuid),
  public.move_chats(uuid[], uuid), public.search_chats(text, uuid) to authenticated;
