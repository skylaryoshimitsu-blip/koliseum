-- Twelve pull requests were merged before the GitHub webhook worked, so only
-- their opening was recorded and they still count as open. Records the merges,
-- at the times GitHub gives. A database without these repos gets nothing.
insert into public.events (resource_id, project_id, source, type, severity, title, url, payload, external_id, occurred_at)
select r.id, r.project_id, 'github', 'pull_request.merged', 'info', o.title, o.url, o.payload,
       format('github:pr:%s:%s:%s:merged', r.external_id, m.number, to_char(m.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), m.at
  from (values
    ('koliseum',  2, timestamptz '2026-12-22 08:12:30Z'),
    ('koliseum',  3, timestamptz '2026-12-22 09:41:31Z'),
    ('koliseum',  4, timestamptz '2026-12-22 10:45:55Z'),
    ('koliseum',  5, timestamptz '2026-12-22 11:59:13Z'),
    ('koliseum',  6, timestamptz '2026-12-22 14:14:01Z'),
    ('koliseum',  7, timestamptz '2026-12-22 14:14:20Z'),
    ('koliseum',  8, timestamptz '2026-12-22 14:34:02Z'),
    ('koliseum',  9, timestamptz '2026-12-22 15:24:23Z'),
    ('agent-kit', 40, timestamptz '2026-12-22 12:18:54Z'),
    ('agent-kit', 41, timestamptz '2026-12-22 12:59:05Z'),
    ('agent-kit', 42, timestamptz '2026-12-22 14:20:17Z'),
    ('agent-kit', 45, timestamptz '2026-12-22 15:24:15Z')
  ) as m (repo, number, at)
  join public.resources r on r.provider = 'github' and r.name = 'skylaryoshimitsu-blip/' || m.repo
  join lateral (
    select e.title, e.url, e.payload from public.events e
     where e.resource_id = r.id and e.type = 'pull_request.open' and e.payload ->> 'number' = m.number::text
     order by e.occurred_at desc limit 1) o on true
on conflict do nothing;
