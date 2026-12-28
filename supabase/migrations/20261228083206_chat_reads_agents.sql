-- Chat can look up the agents. The ones that run in Claude keep their instructions there,
-- so a short description of the job is recorded in the table, not here: this repository is public.
alter table public.claude_agents add column job text check (length(job) <= 2000);

create function public.chat_read_agents()
returns jsonb
language sql stable set search_path = '' as $$
  select private.require_owner();
  select jsonb_build_object(
    'run_in_claude', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'name', c.name, 'job', c.job, 'schedule', c.schedule, 'next_due', private.manila(c.next_due_at),
               'state', c.state, 'dealt_with', c.handled_at is not null,
               'last_report', c.summary, 'reported', private.manila(c.reported_at)) order by c.name), '[]')
        from public.claude_agents c),
    'started_from_koliseum', (
      select coalesce(jsonb_agg(
               jsonb_build_object(
                 'name', a.name, 'project', a.project, 'paused', a.paused, 'setup', a.setup,
                 'day', case when a.schedule_day is not null
                             then (array['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'])[a.schedule_day + 1]
                             when a.schedule_hour is not null then 'every day' end,
                 'hour', a.schedule_hour, 'next_run', private.manila(a.next_run_at),
                 'waiting_for_approval', a.waiting_approval_id is not null)
               || case when p.kind <> 'client' then jsonb_build_object('job', left(a.job, 1500)) else '{}' end
             order by a.name), '[]')
        from public.agent_list a join public.projects p on p.id = a.project_id));
$$;

revoke all on function public.chat_read_agents() from public, anon;
grant execute on function public.chat_read_agents() to authenticated;
