-- Agents that run in Claude by themselves. Koliseum doesn't start them: each one says
-- when it starts and how it ended, and one that was due and said nothing raises an alert.
-- Which agents there are is recorded in the table, not here: this repository is public.

create table public.claude_agents (
  key         text primary key check (key ~ '^[a-z0-9-]{1,40}$'),
  name        text not null,
  -- Its scheduled task in Claude.
  task_id     text not null check (task_id ~ '^trig_[A-Za-z0-9]+$'),
  -- A copy of the schedule in Claude, in the time zone it was set in. No days means every day.
  schedule    text not null,
  days        smallint[],
  month_day   smallint check (month_day between 1 and 28),
  at_time     time not null,
  zone        text not null default 'Asia/Manila',
  next_due_at timestamptz,
  state       text not null default 'new'
              check (state in ('new', 'started', 'waiting', 'finished', 'failed', 'missed', 'quiet')),
  summary     text,
  session_id  text,
  started_at  timestamptz,
  reported_at timestamptz,
  -- When the owner said a run that needed them is dealt with.
  handled_at  timestamptz
);
alter table public.claude_agents enable row level security;
create policy owner_read on public.claude_agents for select to authenticated using (private.is_owner_verified());

create function private.next_claude_time(it public.claude_agents, since timestamptz)
returns timestamptz
language sql stable set search_path = '' as $$
  select min(at) from (
    select (day + it.at_time) at time zone it.zone as at, day
      from generate_series(0, 62) n, lateral (select (since at time zone it.zone)::date + n as day) d) t
   where at > since
     and (it.days is null or extract(dow from day)::smallint = any (it.days))
     and (it.month_day is null or extract(day from day) = it.month_day);
$$;

create function private.set_claude_due() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.next_due_at := private.next_claude_time(new, now());
  return new;
end $$;
create trigger claude_agents_due before insert or update of days, month_day, at_time, zone on public.claude_agents
  for each row execute function private.set_claude_due();

-- What an agent calls, through the owner's Supabase connection in Claude.
create function public.report_claude_agent(agent text, state text, summary text default null, session text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  said text := nullif(btrim(left(report_claude_agent.summary, 500), E' \t\r\n'), '');
  ran  text := regexp_replace(report_claude_agent.session, '^cse_', 'session_');
  it   public.claude_agents;
begin
  if report_claude_agent.state is null or report_claude_agent.state not in ('started', 'waiting', 'finished', 'failed') then
    raise exception 'state must be started, waiting, finished or failed';
  end if;
  if said is null and report_claude_agent.state <> 'started' then raise exception 'Say in one or two sentences what happened.'; end if;
  if ran !~ '^session_[A-Za-z0-9]+$' then ran := null; end if;
  update public.claude_agents a
     set state = report_claude_agent.state, summary = said, reported_at = now(), handled_at = null,
         started_at = case when report_claude_agent.state = 'started' then now() else a.started_at end,
         -- A run that starts without giving its id must not lead to the one before it.
         session_id = case when report_claude_agent.state = 'started' then ran else coalesce(ran, a.session_id) end
   where a.key = report_claude_agent.agent returning * into it;
  if not found then raise exception 'There is no agent with the key %', report_claude_agent.agent; end if;

  if it.state = 'waiting' then
    perform private.add_alert('approvals', it.name || ' needs you', said, '/agents#at-claude-' || it.key, 'claude:' || it.key || ':waiting', '10 minutes');
  else
    update public.alerts a set read_at = now() where a.key like 'claude:' || it.key || ':%' and a.read_at is null;
    if it.state = 'failed' then
      perform private.add_alert('alerts', it.name || ' failed', said, '/agents#at-claude-' || it.key, 'claude:' || it.key || ':failed', '10 minutes');
    end if;
  end if;
  return 'Koliseum has it.';
end $$;

create function public.handle_claude_agent(agent text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.claude_agents a set handled_at = now()
   where a.key = handle_claude_agent.agent and a.state in ('waiting', 'failed', 'missed', 'quiet');
  update public.alerts a set read_at = now() where a.key like 'claude:' || handle_claude_agent.agent || ':%' and a.read_at is null;
end $$;

create function private.check_claude_agents() returns void
language plpgsql security definer set search_path = '' as $$
declare it public.claude_agents;
begin
  -- Due half an hour ago. One that said anything since shortly before then did run.
  for it in select * from public.claude_agents a where a.next_due_at <= now() - interval '30 minutes' for update skip locked loop
    if it.reported_at is null or it.reported_at < it.next_due_at - interval '10 minutes' then
      update public.claude_agents a set state = 'missed', summary = null, session_id = null, handled_at = null where a.key = it.key;
      perform private.add_alert('alerts', it.name || ' didn''t run',
        'It was due ' || to_char(it.next_due_at at time zone 'Asia/Manila', 'FMMon FMDD "at" FMHH12:MI AM') || ' and Koliseum heard nothing',
        '/agents#at-claude-' || it.key, 'claude:' || it.key || ':missed', '10 minutes');
    end if;
    update public.claude_agents a set next_due_at = private.next_claude_time(it, now()) where a.key = it.key;
  end loop;

  for it in select * from public.claude_agents a where a.state = 'started' and a.reported_at < now() - interval '3 hours' for update skip locked loop
    update public.claude_agents a set state = 'quiet' where a.key = it.key;
    perform private.add_alert('alerts', it.name || ' went quiet', 'It started, but hasn''t said how it ended',
      '/agents#at-claude-' || it.key, 'claude:' || it.key || ':quiet', '10 minutes');
  end loop;
end $$;

select cron.schedule('claude-agents', '*/5 * * * *', 'select private.check_claude_agents()');

revoke all on public.claude_agents from anon, authenticated;
grant select on public.claude_agents to authenticated;
revoke all on function public.report_claude_agent(text, text, text, text), public.handle_claude_agent(text),
  private.next_claude_time(public.claude_agents, timestamptz), private.set_claude_due(), private.check_claude_agents()
  from public, anon, authenticated;
grant execute on function public.handle_claude_agent(text) to authenticated;
