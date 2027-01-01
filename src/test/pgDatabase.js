// A real Postgres (PGlite, Postgres compiled to WebAssembly) with stand-ins for
// Supabase's auth and storage schemas and every migration applied, for database
// tests. Sign people in with `as(person)`: their access rules and triggers apply.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

export const MIGRATIONS_DIR = resolve(__dirname, "../../supabase/migrations");

const SUPABASE_STANDINS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage; create schema extensions;
grant usage on schema auth, storage, public to anon, authenticated, service_role;
create table auth.users (
  id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb,
  raw_app_meta_data jsonb default '{}'::jsonb, email_confirmed_at timestamptz, created_at timestamptz default now(),
  last_sign_in_at timestamptz, phone text, deleted_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
grant execute on all functions in schema auth to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint,
  allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid, metadata jsonb, created_at timestamptz default now(), updated_at timestamptz default now(),
  last_accessed_at timestamptz, path_tokens text[] generated always as (string_to_array(name, '/')) stored);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create function storage.filename(name text) returns text language sql immutable as $$
  select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)] $$;
create function storage.extension(name text) returns text language sql immutable as $$ select split_part(storage.filename(name), '.', 2) $$;
grant execute on all functions in schema storage to anon, authenticated, service_role;
`;

// Supabase's automatic rights on new public objects, as the live project gives them.
// The test project gives them only to service_role (scripts/testCopy.mjs).
const AUTOMATIC_RIGHTS = {
  live: `
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`,
  test: `
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
`,
};

/**
 * A new, empty Supabase project: auth and storage stand-ins, no migrations.
 * `start`: "live" (default) gives anon and authenticated automatic rights on new tables,
 * functions and sequences, as the live project does; "test" gives them only to
 * service_role, as the test project does.
 */
export async function supabaseDatabase({ start = "live" } = {}) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(SUPABASE_STANDINS + AUTOMATIC_RIGHTS[start]);
  return db;
}

/** The migration files, oldest first. */
export const migrationNames = () => readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql")).sort();

/** Postgres with every migration in supabase/migrations applied, in order (up to `until`, not included). */
export async function migratedDatabase({ start = "live", until } = {}) {
  const db = await supabaseDatabase({ start });
  for (const name of migrationNames()) {
    if (until && name >= until) break;
    try {
      await db.exec(readFileSync(resolve(MIGRATIONS_DIR, name), "utf8"));
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
  }
  return db;
}

/**
 * Active people, set up the way the app does (sign-up, then an admin activates
 * them). `people` maps a key to { role, manager? } where manager is another key.
 * Customers get a Client record to belong to. Returns key -> uuid.
 */
export async function addPeople(db, people) {
  const ids = {};
  await db.query(`insert into public.agency_records (entity, record_id, payload) values ('Client', 'test-client', '{"id":"test-client","company_name":"Test Co"}') on conflict do nothing`);
  for (const key of Object.keys(people)) {
    const { rows } = await db.query("insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2, now()) returning id", [`${key}@example.test`, { full_name: key }]);
    ids[key] = rows[0].id;
  }
  for (const [key, { role, manager }] of Object.entries(people)) {
    await db.query("update public.agency_profiles set role = $2, status = 'active', client_record_id = $3 where id = $1", [ids[key], role, role === "customer" ? "test-client" : null]);
    await db.query(
      "update public.agency_records set payload = payload || jsonb_build_object('role', $2::text, 'status', 'active', 'reporting_manager_id', $3::text) where entity = 'User' and record_id = $1",
      [ids[key], role, manager ? ids[manager] : ""],
    );
  }
  return ids;
}

/** Run as this signed-in person (null: a server job, outside the access rules). */
export async function as(db, personId) {
  await db.exec("reset role");
  const claims = personId ? JSON.stringify({ sub: personId, role: "authenticated", app_metadata: { provider: "email" } }) : "";
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims]);
  if (personId) await db.exec("set role authenticated");
}

/** The result of a statement, or the error it raised: { rows, affected } or { error, code }. */
export async function attempt(db, sql, params = []) {
  try {
    const result = await db.query(sql, params);
    return { rows: result.rows, affected: result.affectedRows ?? result.rows.length };
  } catch (error) {
    return { error: error.message, code: error.code };
  }
}
