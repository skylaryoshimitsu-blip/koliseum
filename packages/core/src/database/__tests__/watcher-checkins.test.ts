/** Runs the migration in a throwaway Postgres, with just enough of Supabase around it. */

import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const migration = (name: string) =>
  readFileSync(new URL(`../../../../../supabase/migrations/${name}.sql`, import.meta.url), "utf8");

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  const alerts = migration("20261225095657_alerts");
  /** One function, or its trigger, as the first alerts migration made it. */
  const made = (start: string, end = "$$;") => {
    const from = alerts.indexOf(start);
    return alerts.slice(from, alerts.indexOf(end, from) + end.length);
  };
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private; create schema net; create schema cron;
    create function private.is_owner_verified() returns boolean language sql as $$ select false $$;
    create table public.settings (key text primary key, value jsonb not null);
    insert into public.settings values ('alerts_off', '[]'), ('discord_off', '[]');
    create table public.alerts (kind text, title text, body text, href text, key text, at timestamptz default now());
    create table public.resources (provider text, name text, project_id uuid);
    insert into public.resources values ('github', 'Org/App', '00000000-0000-0000-0000-00000000000a');
    create table public.posts (url text, headers jsonb, body jsonb);
    create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as
      $$ insert into public.posts values (url, headers, body); select 1::bigint $$;
    create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
    create function public.discord_bot() returns table (token text, channel_id text) language sql as $$ select 't', '9' $$;
    create table public.projects (id uuid, name text);
    insert into public.projects values ('00000000-0000-0000-0000-00000000000a', 'App');
    create table public.notices (id uuid default gen_random_uuid(), kind text, repo text, body text);
    ${made("create function private.first_line(")}
    ${made("create function private.add_alert(")}
    ${made("create function private.alert_notice(")}
    ${made("create trigger notices_alert", ";")}
    grant usage on schema public, private to anon, authenticated, service_role;
  `);
  await db.exec(migration("20261231173000_watcher_checkins_and_alert_titles"));
}, 30_000);
afterAll(() => db.close());
beforeEach(() => db.exec(`reset role; truncate public.watchers, public.alerts, public.posts, public.notices;
  update public.settings set value = '[]' where key = 'discord_off'`));

const checkin = (hours = "22-07", days = "1,2,3,4,5", zone = "Asia/Manila") =>
  db.query("select public.watcher_checkin('w', 'org/app', $1, $2, $3)", [hours, days, zone]);
const seen = (at: string) => db.query("update public.watchers set seen_at = $1", [at]);
const look = async (at: string) => {
  await db.query("select private.find_quiet_watchers($1)", [at]);
  return Number((await db.query<{ n: number }>("select count(*)::int as n from public.alerts")).rows[0]!.n);
};

// Manila is UTC+8. Monday 4 January 2027, 22:00 there is 14:00 UTC.
describe("quiet watchers", () => {
  it("alerts once for each silence, here and in Discord", async () => {
    await checkin();
    await seen("2027-01-04T15:00:00Z");
    expect(await look("2027-01-04T15:20:00Z")).toBe(0);
    expect(await look("2027-01-04T15:26:00Z")).toBe(1);
    expect(await look("2027-01-04T16:30:00Z")).toBe(1);
    await seen("2027-01-04T17:00:00Z");
    expect(await look("2027-01-04T17:30:00Z")).toBe(2);
    const { rows } = await db.query<{ url: string; body: { content: string } }>("select url, body from public.posts");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.url).toBe("https://discord.com/api/v10/channels/9/messages");
    const alert = (await db.query<{ href: string }>("select href from public.alerts")).rows[0]!;
    expect(alert.href).toBe("/projects/00000000-0000-0000-0000-00000000000a");
  });

  it.each([
    ["before the shift", "2027-01-04T13:50:00Z", 0],
    ["in its first 25 minutes", "2027-01-04T14:20:00Z", 0],
    ["when a Mac never woke for it", "2027-01-04T14:26:00Z", 1],
    ["after midnight", "2027-01-04T18:00:00Z", 1],
    ["after the shift", "2027-01-04T23:30:00Z", 0],
    ["on Saturday morning, still Friday's shift", "2027-01-08T20:00:00Z", 1],
    ["on Saturday night", "2027-01-09T16:00:00Z", 0],
    ["early on Monday, no shift from Sunday", "2027-01-03T20:00:00Z", 0],
  ])("%s", async (_when, at, alerts) => {
    await checkin();
    await seen("2027-01-01T00:00:00Z");
    expect(await look(at)).toBe(alerts);
  });

  it("handles a shift within one day, and Discord switched off", async () => {
    await db.exec(`update public.settings set value = '["alerts"]' where key = 'discord_off'`);
    await checkin("09-17", "1", "UTC");
    await seen("2027-01-01T00:00:00Z");
    expect(await look("2027-01-04T17:10:00Z")).toBe(0);
    expect(await look("2027-01-04T10:00:00Z")).toBe(1);
    expect((await db.query("select * from public.posts")).rows).toHaveLength(0);
  });

  it("refuses a shift it can't read, and anyone but the service", async () => {
    await expect(checkin("22-07", "1", "Mars/Base")).rejects.toThrow(/unknown time zone/);
    await expect(checkin("10pm", "1")).rejects.toThrow(/check constraint/);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`reset role; set role ${role}`);
      await expect(checkin()).rejects.toThrow(/permission denied/);
    }
    await db.exec("reset role; set role service_role");
    await checkin();
  });
});

describe("alerts from sessions", () => {
  const raised = async (kind: string, body: string) => {
    await db.query("insert into public.notices (kind, repo, body) values ($1, 'Org/App', $2)", [kind, body]);
    return (await db.query<{ title: string; body: string }>("select title, body from public.alerts")).rows;
  };

  it("puts the problem in the title and what happened under it", async () => {
    const said = "🚨 **Serious finding** · PR #1\n**What happened:** Two were confirmed.\n**What I need from you:** Read it.";
    expect(await raised("alerts", said)).toEqual([{ title: "Serious finding · PR #1", body: "Two were confirmed." }]);
  });

  it.each([
    ["one line", "alerts", "Build failed", { title: "Build failed", body: "" }],
    ["no words at all", "alerts", "🚨", { title: "A session reported a problem", body: "" }],
    ["a report, as before", "reports", "Mon to Tue\nMore", { title: "New report", body: "Mon to Tue" }],
    ["a log line, as before", "log", "Pushed", { title: "App", body: "Pushed" }],
  ])("%s", async (_what, kind, said, alert) => {
    expect(await raised(kind, said)).toEqual([alert]);
  });
});
