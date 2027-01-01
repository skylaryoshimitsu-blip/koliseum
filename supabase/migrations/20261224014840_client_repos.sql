-- A client's private repos. The own GitHub token is fine-grained, so it cannot
-- reach repos shared by another account; a second connection holds a token that
-- can, limited to the client's accounts.

alter table public.connections
  add column owners     text[] check (cardinality(owners) > 0),
  add column project_id uuid references public.projects (id) on delete set null;

comment on column public.connections.owners is
  'GitHub accounts this connection covers. Null: everything its token sees.';
comment on column public.connections.project_id is
  'Project that newly found resources are filed under. Null: they wait in the unassigned tray.';

create index connections_project_id_idx on public.connections (project_id);

-- Only on first sight: moving a resource by hand afterwards sticks.
create function private.file_new_resource() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.project_id is null then
    select c.project_id into new.project_id from public.connections c where c.id = new.connection_id;
  end if;
  return new;
end;
$$;
revoke all on function private.file_new_resource() from public, anon, authenticated;

create trigger resources_file_new before insert on public.resources
  for each row execute function private.file_new_resource();

-- A database without these rows gets nothing. The client's names here are placeholders: this file ran
-- with the real ones, and a file that has been applied never runs again.
update public.connections set owners = array['skylaryoshimitsu-blip']
 where secret_name = 'GITHUB_TOKEN_OWN';

insert into public.connections (provider, label, owner_kind, client_name, secret_name, owners, project_id)
select 'github', 'Client GitHub', 'client', 'Client', 'GITHUB_TOKEN_CLIENT',
       array['client-org'], p.id
  from public.projects p where p.name = 'Client' and p.kind = 'client';

-- The website is already listed through the own token. Move it, keeping its history.
update public.resources r set connection_id = c.id
  from public.connections c
 where c.secret_name = 'GITHUB_TOKEN_CLIENT' and r.provider = 'github'
   and r.name = 'client-org/website';
