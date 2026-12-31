-- A watcher runs on the owner's own computer and checks in every 10 minutes. One that is
-- asleep can't say so, so Koliseum looks for the check-ins that are missing during its shift.

create table public.watchers (
  name       text primary key check (name ~ '^[A-Za-z0-9_-]{1,40}$'),
  repo       text not null,
  -- Local hours, as in the watcher's settings: 22-07 runs past midnight. A shift belongs to the day it starts on.
  hours      text not null check (hours ~ '^([01][0-9]|2[0-4])-([01][0-9]|2[0-4])$'),
  days       text not null check (days ~ '^[1-7](,[1-7])*$'),
  time_zone  text not null,
  seen_at    timestamptz not null default now(),
  -- The check-in after which the owner was told, so one silence is one alert.
  told_after timestamptz
);
alter table public.watchers enable row level security;
create policy owner_read on public.watchers for select to authenticated using ((select private.is_owner_verified()));
revoke all on public.watchers from anon, authenticated;
grant select on public.watchers to authenticated;

create function public.watcher_checkin(watcher text, repo text, hours text, days text, time_zone text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = watcher_checkin.time_zone) then
    raise exception 'unknown time zone';
  end if;
  insert into public.watchers as w (name, repo, hours, days, time_zone)
  values (watcher_checkin.watcher, watcher_checkin.repo, watcher_checkin.hours, watcher_checkin.days, watcher_checkin.time_zone)
  on conflict on constraint watchers_pkey do update
    set repo = excluded.repo, hours = excluded.hours, days = excluded.days, time_zone = excluded.time_zone, seen_at = now();
end $$;
revoke all on function public.watcher_checkin(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.watcher_checkin(text, text, text, text, text) to service_role;

create function private.on_shift(w public.watchers, at timestamptz) returns boolean
language sql stable set search_path = '' as $$
  select case
      when s.first < s.last then s.hour >= s.first and s.hour < s.last and s.today = any (s.days)
      else (s.hour >= s.first and s.today = any (s.days))
        or (s.hour < s.last and (case s.today when 1 then 7 else s.today - 1 end) = any (s.days)) end
    from (select extract(hour from l.t)::int as hour, extract(isodow from l.t)::int as today,
                 split_part(w.hours, '-', 1)::int as first, split_part(w.hours, '-', 2)::int as last,
                 string_to_array(w.days, ',')::int[] as days
            from (select on_shift.at at time zone w.time_zone as t) l) s;
$$;

-- 25 minutes is two check-ins missed, with room for a slow one. A shift that has just started gets
-- the same time. The alert is in Koliseum, on the phone, and in Discord's approvals channel.
create function private.find_quiet_watchers(at timestamptz default now()) returns void
language plpgsql security definer set search_path = '' as $$
declare
  w     public.watchers;
  bot   record;
  about text;
begin
  for w in select * from public.watchers q
            where q.seen_at < find_quiet_watchers.at - interval '25 minutes' and q.told_after is distinct from q.seen_at
              and private.on_shift(q, find_quiet_watchers.at) and private.on_shift(q, find_quiet_watchers.at - interval '25 minutes')
              for update skip locked
  loop
    update public.watchers u set told_after = u.seen_at where u.name = w.name;
    about := 'It missed two check-ins during your shift. Check that the Mac is awake and online.';
    perform private.add_alert('alerts', 'Watcher is not answering', about,
      coalesce((select '/projects/' || r.project_id from public.resources r
                 where r.provider = 'github' and lower(r.name) = lower(w.repo) and r.project_id is not null limit 1), '/log'),
      'watcher:' || w.name || ':' || extract(epoch from w.seen_at));
    if not exists (select 1 from public.settings s where s.key = 'discord_off' and s.value ? 'alerts') then
      select * into bot from public.discord_bot();
      if bot.token is not null and bot.channel_id is not null then
        perform net.http_post(
          url := 'https://discord.com/api/v10/channels/' || bot.channel_id || '/messages',
          headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bot ' || bot.token),
          body := jsonb_build_object('content', '🚨 **Watcher is not answering** · ' || split_part(w.repo, '/', 2) || E'\n' || about
            || E'\nhttps://github.com/' || w.repo, 'allowed_mentions', '{"parse": []}'::jsonb));
      end if;
    end if;
  end loop;
end $$;
revoke all on function private.on_shift(public.watchers, timestamptz), private.find_quiet_watchers(timestamptz) from public, anon, authenticated;
select cron.schedule('quiet-watchers', '*/5 * * * *', 'select private.find_quiet_watchers()');

-- A session's alert says what is wrong in its title: the first line of the message. The line under it
-- is the message's next one. Everything else about this function is as it was.
create or replace function private.alert_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  problem text := case when new.kind = 'alerts' then nullif(private.first_line(new.body), '') end;
  -- The message without its first line.
  rest    text := btrim(substr(btrim(new.body, E' \r\n\t'), length(split_part(btrim(new.body, E' \r\n\t'), E'\n', 1)) + 1), E' \r\n\t');
begin
  perform private.add_alert(new.kind,
    case new.kind when 'lessons' then 'New lesson to look at' when 'reports' then 'New report'
      when 'alerts' then coalesce(problem, 'A session reported a problem')
      else coalesce((select p.name from public.resources r join public.projects p on p.id = r.project_id
                      where r.provider = 'github' and r.name = new.repo limit 1), new.repo, 'Session log') end,
    case when problem is null then new.body else regexp_replace(rest, '^\*\*What happened:\*\* *', '') end,
    case new.kind when 'lessons' then '/#lessons' when 'reports' then '/reports?open=' || new.id else '/log' end,
    'notice:' || new.id);
  return null;
end $$;
