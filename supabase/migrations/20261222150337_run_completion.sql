-- Phase 3, Step 0: run completion.
--
-- Adds the 'stale' status, a last_seen_at heartbeat for the engine to judge it
-- by, and files runs under their repo's project whenever a repo is grouped.

alter table public.runs drop constraint runs_status_check;
alter table public.runs add constraint runs_status_check
  check (status in ('running','succeeded','failed','cancelled','stale'));

alter table public.runs add column last_seen_at timestamptz;
update public.runs set last_seen_at = coalesce(finished_at, started_at);
alter table public.runs alter column last_seen_at set default now(),
                        alter column last_seen_at set not null;

-- Grouping a repo files its runs under the same project.
create function public.file_runs_by_repo() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.runs set project_id = new.project_id where repo = new.name;
  return new;
end $$;
revoke execute on function public.file_runs_by_repo() from public, anon, authenticated;
create trigger resources_file_runs after update of project_id on public.resources
  for each row when (new.provider = 'github')
  execute function public.file_runs_by_repo();
