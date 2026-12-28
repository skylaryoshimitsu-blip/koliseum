/** Runs the migration in a throwaway Postgres, with just enough of Supabase around it. */

import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const OWNER = "00000000-0000-0000-0000-000000000001";
const OTHER = "00000000-0000-0000-0000-000000000002";
const WARNING = "00000000-0000-0000-0000-00000000000a";

const migration = (name: string) =>
  readFileSync(new URL(`../../../../../supabase/migrations/${name}.sql`, import.meta.url), "utf8");
/** One function as a real migration defines it. */
const defined = (file: string, start: string) => {
  const sql = migration(file);
  const from = sql.indexOf(start);
  return sql.slice(from, sql.indexOf("$$;", from) + 3);
};

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create schema private;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select nullif(current_setting('test.jwt', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
    create table public.settings (key text primary key, value jsonb not null);
    insert into public.settings values ('owner_user_id', '"${OWNER}"');
    create table public.database_warnings (id uuid primary key, title text);
    insert into public.database_warnings values ('${WARNING}', 'T');
    create function public.touch_updated_at() returns trigger language plpgsql as
      $$ begin new.updated_at = now(); return new; end; $$;
    ${defined("20261225053110_owner_needs_both_steps", "create or replace function private.is_owner()")}
    ${defined("20261223060843_chat", "create function private.is_owner_verified()")}
    grant usage on schema public, auth, private to anon, authenticated;
  `);
  await db.exec(migration("20261228070000_mark_warnings_safe"));
});
afterAll(() => db.close());
beforeEach(() => db.exec("reset role; update public.database_warnings set safe_at = null"));

const mark = async (role: "anon" | "authenticated", claims: object, safe = true) => {
  await db.exec(`reset role; select set_config('test.jwt', '${JSON.stringify(claims)}', false); set role ${role}`);
  return db.query("select public.set_warnings_safe($1::uuid[], $2)", [[WARNING], safe]);
};
const marked = async () => {
  await db.exec("reset role");
  return (await db.query<{ safe_at: Date | null }>("select safe_at from public.database_warnings")).rows[0]!.safe_at;
};

describe("set_warnings_safe", () => {
  it("lets the owner with the second factor mark one and take it back", async () => {
    await mark("authenticated", { sub: OWNER, aal: "aal2" });
    expect(await marked()).not.toBeNull();
    await mark("authenticated", { sub: OWNER, aal: "aal2" }, false);
    expect(await marked()).toBeNull();
  });

  it.each([
    ["the owner without the second factor", "authenticated", { sub: OWNER, aal: "aal1" }],
    ["someone else with a second factor", "authenticated", { sub: OTHER, aal: "aal2" }],
    ["a caller who isn't signed in", "anon", {}],
  ] as const)("refuses %s", async (_who, role, claims) => {
    await expect(mark(role, claims)).rejects.toThrow(/not authorised|permission denied/);
    expect(await marked()).toBeNull();
  });

  it("gives touch_updated_at a fixed search path", async () => {
    const { rows } = await db.query<{ proconfig: string[] }>("select proconfig from pg_proc where proname = 'touch_updated_at'");
    expect(rows[0]!.proconfig).toEqual(['search_path=""']);
  });
});
