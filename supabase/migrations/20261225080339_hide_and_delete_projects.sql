-- A project can be hidden, which only changes where it is shown, or deleted
-- from Koliseum. Neither touches GitHub, Vercel or Supabase.

alter table public.projects add column hidden boolean not null default false;

-- Takes its agents and their schedules with it. Its repos, sites and databases
-- go back to Unassigned; events, runs, tasks and chats stay without a project.
create function public.delete_project(project uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  title text;
begin
  perform private.require_owner();
  select p.name into title from public.projects p where p.id = delete_project.project for update;
  if title is null then return; end if;
  -- Its tie to the project is what marks everything it finds as the client's.
  if exists (select 1 from public.connections c where c.project_id = delete_project.project) then
    raise exception '% has its own connection, so it cannot be deleted. Hide it instead.', title;
  end if;
  if exists (select 1 from public.agent_work w join public.tasks t on t.id = w.task_id
              where t.project_id = delete_project.project and w.progress in ('starting', 'started', 'running')) then
    raise exception 'An agent is working on %. Let it finish or stop it first.', title;
  end if;
  if exists (select 1 from public.tasks t join public.approvals a on a.task_id = t.id
              where t.project_id = delete_project.project and a.decision = 'pending') then
    raise exception '% has something waiting for your approval on Home. Approve or reject it first.', title;
  end if;
  -- Nothing can be started for them any more.
  update public.tasks t set status = 'cancelled'
   where t.project_id = delete_project.project and t.status in ('open', 'in_progress', 'blocked');
  delete from public.projects p where p.id = delete_project.project;
end $$;
revoke all on function public.delete_project(uuid) from public, anon;
grant execute on function public.delete_project(uuid) to authenticated;

-- The function is the only way, so its checks can't be stepped around.
drop policy owner_delete on public.projects;
