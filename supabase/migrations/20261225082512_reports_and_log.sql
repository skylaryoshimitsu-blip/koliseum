-- What agent-kit sessions post is kept here too, and each kind of message can
-- be switched off in Discord. Switching one off never stops it being kept.

create table public.notices (
  id   uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('approvals', 'agents', 'alerts', 'reports', 'lessons', 'log')),
  repo text,
  body text not null,
  -- A report's PDF, as base64.
  pdf  text,
  at   timestamptz not null default now()
);
create index notices_at on public.notices (at desc);
alter table public.notices enable row level security;
create policy owner_read on public.notices for select to authenticated using ((select private.is_owner_verified()));

-- The kinds that are switched off in Discord.
insert into public.settings (key, value) values ('discord_off', '[]');

create function public.switch_discord(kind text, send boolean) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  if send is null or kind is null or kind not in ('approvals', 'agents', 'alerts', 'reports', 'lessons', 'log') then
    raise exception 'There is no such switch';
  end if;
  update public.settings s
     set value = case when send then s.value - switch_discord.kind
                      else (s.value - switch_discord.kind) || to_jsonb(switch_discord.kind) end,
         updated_at = now()
   where s.key = 'discord_off';
end $$;
revoke all on function public.switch_discord(text, boolean) from public, anon;
grant execute on function public.switch_discord(text, boolean) to authenticated;

-- Every report there is: the ones automations write, and the weekly one a session sends.
create view public.reports with (security_invoker = true) as
  select r.id, a.action as kind, r.summary, coalesce(r.output, r.summary) as body, r.status,
         a.action = 'work.report' and r.output is not null as has_pdf,
         coalesce(
           -- A work report can cover several projects. A client's has its own report.
           case when a.action = 'work.report' and split_part(r.trigger_key, ':', 5) = 'own' then
             (select array_agg(distinct s.project_id) from public.runs s join public.projects p on p.id = s.project_id
               where s.claude_session_id = split_part(r.trigger_key, ':', 4) and p.kind <> 'client') end,
           array_remove(array[r.project_id], null)) as project_ids,
         r.started_at as at, t.id as fix_task, t.status as fix_status, f.id as fix_approval, f.decision as fix_decision
    from public.runs r join public.automations a on a.id = r.automation_id
    -- What a failed deploy was filed as, and whether its fix was asked for.
    left join public.tasks t on a.action = 'deploy.triage' and r.trigger_key = 'event:' || t.source_key
    left join public.approvals f on f.task_id = t.id
   where a.action in ('work.report', 'morning.brief', 'database.check', 'deploy.triage') and r.status <> 'running'
  union all
  select n.id, 'weekly.report', null, n.body, 'succeeded', n.pdf is not null, '{}'::uuid[], n.at, null, null, null, null
    from public.notices n where n.kind = 'reports';
revoke all on public.reports from anon;
grant select on public.reports to authenticated;

-- The Start fix button, as in Discord: it asks for the approval that starts the work.
create function public.ask_for_fix(task uuid) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner();
  if not exists (select 1 from public.tasks t where t.id = ask_for_fix.task and t.source_key is not null and t.status = 'open') then
    raise exception 'That is no longer open';
  end if;
  perform public.start_fix(ask_for_fix.task);
end $$;
revoke all on function public.ask_for_fix(uuid) from public, anon;
grant execute on function public.ask_for_fix(uuid) to authenticated;
