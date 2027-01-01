// Builds the test copy's SQL files from supabase/migrations, so they can never be out of
// date: `npm run test-copy:build` writes them, and a test fails when the files in the
// repository differ from what this builds.
//
//   supabase/test-copy/setup.sql  every migration, in order, in one transaction, behind a
//                                 guard that stops on any database that is not new and empty
//   supabase/test-copy/check.sql  read-only checks; runs only where setup.sql left its marker
//
// sample-data.sql is written by hand (it is data, not schema) and has the same marker guard.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const MIGRATIONS_DIR = resolve(ROOT, "supabase/migrations");
export const TEST_COPY_DIR = resolve(ROOT, "supabase/test-copy");

/** The migrations, oldest first: [{ name, sql }]. */
export function migrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d{14}_[a-z0-9_]+\.sql$/.test(file))
    .sort()
    .map((name) => ({ name, sql: readFileSync(resolve(MIGRATIONS_DIR, name), "utf8") }));
}

const withoutComments = (sql) => sql.replace(/--[^\n]*/g, "");

/** Tables the migrations create in public (and do not drop again), A–Z. */
export function migrationTables(list = migrations()) {
  const tables = new Set();
  for (const { sql } of list) {
    const text = withoutComments(sql);
    for (const [, name] of text.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_]+)/gi)) tables.add(name.toLowerCase());
    for (const [, name] of text.matchAll(/drop table (?:if exists )?(?:public\.)?([a-z_]+)/gi)) tables.delete(name.toLowerCase());
  }
  return [...tables].sort();
}

/**
 * Storage buckets and whether each is public, as the migrations last set them:
 * { id: public }. Read from their `insert into storage.buckets … values ('id', 'name', public`.
 */
export function migrationBuckets(list = migrations()) {
  const buckets = {};
  for (const { sql } of list) {
    const text = withoutComments(sql);
    for (const [, id, isPublic] of text.matchAll(/insert into storage\.buckets\s*\([^)]*\)\s*values\s*\(\s*'([a-z0-9-]+)'\s*,\s*'[^']*'\s*,\s*(true|false)/gi)) {
      buckets[id] = isPublic.toLowerCase() === "true";
    }
    for (const [, isPublic, id] of text.matchAll(/update storage\.buckets\s+set\s+public\s*=\s*(true|false)\s+where\s+id\s*=\s*'([a-z0-9-]+)'/gi)) {
      buckets[id] = isPublic.toLowerCase() === "true";
    }
  }
  return buckets;
}

// Workspaces steps 3 and 4: the tables that have workspace_id, and the unique rules that
// count per workspace. check.sql checks them once setup.sql includes those migrations.
export const WORKSPACE_COLUMNS_MIGRATION = "20270122000000_workspace_columns.sql";
export const WORKSPACE_UNIQUE_RULES_MIGRATION = "20270123000000_workspace_unique_rules.sql";
export const WORKSPACE_KEYS_MIGRATION = "20270124000000_workspace_keys.sql";
export const WORKSPACE_ROLES_MIGRATION = "20270125000000_workspace_roles.sql";
// The speed migration: access rules call their no-argument role checks as (select …).
export const POLICY_SPEED_MIGRATION = "20270126000000_policy_speed.sql";
// Step 0b: what anon and authenticated may do on public, exactly (table, role, right; a
// column right is "table.column").
export const TABLE_RIGHTS_MIGRATION = "20270127000000_table_rights.sql";
const columns = (table, right, names) => names.map((name) => `${table}.${name} authenticated ${right}`);
export const TABLE_RIGHTS = [
  "agency_customer_invitations authenticated SELECT",
  "agency_email_activity authenticated SELECT",
  "agency_private_settings authenticated INSERT",
  "agency_private_settings authenticated SELECT",
  "agency_private_settings authenticated UPDATE",
  "agency_profiles authenticated SELECT",
  "agency_profiles authenticated UPDATE",
  "agency_records authenticated DELETE",
  "agency_records authenticated INSERT",
  "agency_records authenticated SELECT",
  "agency_records authenticated UPDATE",
  "agency_remote_work_profiles authenticated SELECT",
  ...columns("agency_remote_work_profiles", "UPDATE", ["preferred_communication", "remote_location", "timezone", "updated_at", "working_days", "working_hours_end", "working_hours_start"]),
  "agency_remote_work_settings authenticated SELECT",
  ...columns("agency_remote_work_settings", "UPDATE", ["default_timezone", "default_work_arrangement", "default_working_days", "default_working_hours_end", "default_working_hours_start", "enabled", "updated_at", "updated_by"]),
  "agency_staff_availability authenticated SELECT",
  ...columns("agency_staff_availability", "UPDATE", ["availability"]),
  "auth_security_audit authenticated SELECT",
  "auth_security_settings authenticated SELECT",
  "backup_runs authenticated SELECT",
  "client_request_links authenticated SELECT",
  "notification_settings authenticated INSERT",
  "notification_settings authenticated SELECT",
  ...columns("notification_settings", "UPDATE", ["off_kinds", "updated_at", "user_id"]),
  "notifications authenticated SELECT",
  ...columns("notifications", "UPDATE", ["read_at"]),
  "staff_invitations authenticated SELECT",
  "task_stage_events authenticated SELECT",
  "user_account_profiles authenticated SELECT",
  ...columns("user_account_profiles", "UPDATE", ["avatar_url", "display_name", "security_notifications_enabled", "username"]),
  "workspace_members authenticated SELECT",
  ...columns("workspaces", "SELECT", ["id", "name", "slug"]),
].sort();
// Step 7: every access rule in public checks the row's workspace.
export const WORKSPACE_RULES_MIGRATION = "20270128000000_workspace_rules.sql";
// The rights listing check.sql and the tests compare with TABLE_RIGHTS.
export const RIGHTS_LISTING_SQL = `select c.relname || ' ' || coalesce(nullif(pg_get_userbyid(a.grantee), ''), 'PUBLIC') || ' ' || a.privilege_type as line
    from pg_class c, aclexplode(c.relacl) a
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
    union all
    select c.relname || '.' || t.attname || ' ' || coalesce(nullif(pg_get_userbyid(a.grantee), ''), 'PUBLIC') || ' ' || a.privilege_type
    from pg_class c join pg_attribute t on t.attrelid = c.oid, aclexplode(t.attacl) a
    where c.relnamespace = 'public'::regnamespace and t.attacl is not null
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))`;
// Step 5: each table's new primary key, and its old key, kept as the unique rule <table>_old_key.
export const WORKSPACE_KEYS = {
  agency_records: [["workspace_id", "entity", "record_id"], ["entity", "record_id"]],
  agency_email_settings: [["workspace_id"], ["id"]],
  agency_private_settings: [["workspace_id"], ["id"]],
  agency_remote_work_settings: [["workspace_id"], ["id"]],
  agency_number_sequences: [["workspace_id", "kind", "year"], ["kind", "year"]],
  agency_staff_availability: [["workspace_id", "staff_id"], ["staff_id"]],
  agency_remote_work_profiles: [["workspace_id", "staff_id"], ["staff_id"]],
  notification_settings: [["workspace_id", "user_id"], ["user_id"]],
  client_request_links: [["workspace_id", "client_id"], ["client_id"]],
  task_assignment_history: [["workspace_id", "task_id", "user_id"], ["task_id", "user_id"]],
};
export const WORKSPACE_TABLES = [
  "agency_records", "staff_invitations", "agency_customer_invitations", "agency_email_settings",
  "agency_private_settings", "auth_security_audit", "agency_remote_work_settings", "agency_remote_work_profiles",
  "agency_staff_availability", "agency_number_sequences", "agency_email_activity", "client_request_links",
  "request_link_sessions", "notifications", "notification_settings", "task_stage_events", "task_assignment_history",
];
export const WORKSPACE_UNIQUE_RULES = [
  "agency_records_unique_invoice_number", "agency_records_unique_proposal_number", "agency_records_unique_receipt_number",
  "agency_records_unique_payslip_number", "agency_records_unique_recurring_expense_period", "agency_records_one_task_per_request",
  "staff_invitations_one_open_per_email", "agency_customer_invitations_one_open_per_client_email",
  "agency_customer_invitations_one_open_per_email", "agency_customer_invitations_one_open_owner_per_client",
  "request_link_sessions_job_id_key",
];

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const textArray = (values) => `array[${values.map(quote).join(", ")}]::text[]`;

/** The guard every test-copy file starts with, after setup.sql has run. */
export const MARKER_GUARD = `do $guard$
begin
  if to_regclass('test_copy.marker') is null then
    raise exception 'STOPPED: this is not the Agency OS test copy (the marker left by setup.sql is missing). Nothing was changed.'
      using hint = 'Run this file only on the AGENCY OS - TEST project (isoonryhbsllsliazpli), after setup.sql.';
  end if;
end
$guard$;`;

export const SERVICE_ROLE_GRANTS = `grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
`;

export function buildSetupSql(list = migrations()) {
  const buckets = Object.keys(migrationBuckets(list)).sort();
  const names = list.map((item) => item.name);
  const parts = [
    `-- GENERATED by scripts/testCopy.mjs (npm run test-copy:build). Do not edit by hand.
-- Agency OS test copy: every migration in supabase/migrations, oldest first (${names.length} files,
-- the last ${names.at(-1)}).
--
-- Run ONLY on the new, empty AGENCY OS - TEST project (isoonryhbsllsliazpli), in SQL Editor.
-- It stops before changing anything when the database is not new and empty:
--   * any table already in the public schema (the live database has agency_records and more),
--   * any of the app's storage buckets already there,
--   * any login already there,
--   * the test-copy marker already there (setup already ran).
-- Everything runs in one transaction: an error anywhere leaves the database as it was.

begin;

do $guard$
declare
  found_tables text;
  found_buckets text;
  found_logins bigint;
begin
  select string_agg(tablename, ', ' order by tablename) into found_tables
  from pg_tables where schemaname = 'public';
  if found_tables is not null then
    raise exception 'STOPPED: this database already has tables (%). setup.sql runs only on a new, empty test project. Nothing was changed.', found_tables;
  end if;

  select string_agg(id, ', ' order by id) into found_buckets
  from storage.buckets where id = any (${textArray(buckets)});
  if found_buckets is not null then
    raise exception 'STOPPED: this project already has the app''s storage buckets (%). Nothing was changed.', found_buckets;
  end if;

  select count(*) into found_logins from auth.users;
  if found_logins > 0 then
    raise exception 'STOPPED: this project already has % login(s). Run setup.sql first, on a new project, before adding any login. Nothing was changed.', found_logins;
  end if;

  if to_regnamespace('test_copy') is not null then
    raise exception 'STOPPED: setup.sql has already run on this project. Nothing was changed.';
  end if;
end
$guard$;

-- The marker the sample-data and check files look for. Not reachable from the app.
create schema test_copy;
revoke all on schema test_copy from public;
create table test_copy.marker (
  label text not null check (label = 'agency-os-test'),
  migrations text[] not null,
  created_at timestamptz not null default now(),
  sample_loaded_at timestamptz
);
revoke all on test_copy.marker from public;
insert into test_copy.marker (label, migrations) values ('agency-os-test', ${textArray(names)});
`,
  ];
  for (const { name, sql } of list) {
    parts.push(`\n-- ============================================================================\n-- ${name}\n-- ============================================================================\n${sql.trimEnd()}\n`);
  }
  parts.push(`
-- ============================================================================
-- service_role access (the Edge Functions use it)
-- ============================================================================
-- A new Supabase project may not give automatic table access, and the migrations before
-- the grants rule (see AGENTS.md) rely on it. Give service_role access to everything in
-- public, now and for what is created later. anon and authenticated are not changed:
-- they keep only what the migrations grant them.
${SERVICE_ROLE_GRANTS}
commit;

select 'Setup finished: ${names.length} migrations applied. Next: add the test logins, then run sample-data.sql.' as result;
`);
  return parts.join("");
}

export function buildCheckSql(list = migrations()) {
  const tables = migrationTables(list);
  const buckets = migrationBuckets(list);
  const bucketRows = Object.entries(buckets).sort(([a], [b]) => a.localeCompare(b))
    .map(([id, isPublic]) => `    (${quote(id)}, ${isPublic})`).join(",\n");
  return `-- GENERATED by scripts/testCopy.mjs (npm run test-copy:build). Do not edit by hand.
-- Agency OS test copy: read-only checks. Changes nothing. Every line should say PASS.
-- Runs only on the test copy (where setup.sql left its marker).

${MARKER_GUARD}

with
expected_tables(name) as (select unnest(${textArray(tables)})),
expected_buckets(id, is_public) as (
  values
${bucketRows}
),
test_logins(email, role) as (
  values
    ('test-admin@example.com', 'admin'), ('test-manager@example.com', 'user'),
    ('test-staff1@example.com', 'user'), ('test-staff2@example.com', 'user'),
    ('test-customer1@example.com', 'customer'), ('test-customer2@example.com', 'customer')
),
marker as (select * from test_copy.marker limit 1),
checks(n, result) as (
  select 1, case when (select label from marker) = 'agency-os-test' then 'PASS' else 'FAIL' end
    || ' this is the test copy (marker made ' || coalesce((select created_at::date::text from marker), '?') || ')'
  union all
  select 2, case when (select migrations from marker) = ${textArray(list.map((item) => item.name))}
    then 'PASS' else 'FAIL' end || ' setup used the current ${list.length} migrations (last ${list.at(-1).name})'
  union all
  select 3, case when count(*) = 0 then 'PASS every one of the ${tables.length} tables exists'
    else 'FAIL missing tables: ' || string_agg(name, ', ') end
  from expected_tables where to_regclass('public.' || name) is null
  union all
  select 4, case
    when not has_schema_privilege('service_role', 'public', 'USAGE')
      then 'FAIL service_role (used by the Edge Functions) cannot use the public schema, so every Edge Function would fail. Grant it access before going on.'
    when count(*) = 0 then 'PASS service_role (used by the Edge Functions) can read, add, change and delete in all ${tables.length} tables'
    else 'FAIL service_role (used by the Edge Functions) lacks access to ' || count(*) || ' of ${tables.length} tables, so the Edge Functions would fail: '
      || string_agg(name || ' (no ' || missing || ')', ', ' order by name) || '. Grant it access before going on.' end
  from (
    select e.name, array_to_string(array_remove(array[
        case when not has_table_privilege('service_role', 'public.' || e.name, 'SELECT') then 'SELECT' end,
        case when not has_table_privilege('service_role', 'public.' || e.name, 'INSERT') then 'INSERT' end,
        case when not has_table_privilege('service_role', 'public.' || e.name, 'UPDATE') then 'UPDATE' end,
        case when not has_table_privilege('service_role', 'public.' || e.name, 'DELETE') then 'DELETE' end
      ], null), '/') as missing
    from expected_tables e where to_regclass('public.' || e.name) is not null
  ) t where missing <> ''
  union all
  select 5, case when count(*) = 0 then 'PASS service_role can use every number counter (sequence) in public'
    else 'FAIL service_role cannot use these number counters, so adding rows would fail: ' || string_agg(sequence_name, ', ' order by sequence_name) end
  from information_schema.sequences
  where sequence_schema = 'public' and not has_sequence_privilege('service_role', 'public.' || quote_ident(sequence_name), 'USAGE')
  union all
  select 10 + row_number() over (order by e.id),
    case when b.id is null then 'FAIL bucket ' || e.id || ' is missing'
      when b.public is distinct from e.is_public then 'FAIL bucket ' || e.id || ' should be ' || case when e.is_public then 'public' else 'private' end
      else 'PASS bucket ' || e.id || ' exists and is ' || case when e.is_public then 'public' else 'private' end end
  from expected_buckets e left join storage.buckets b on b.id = e.id
${tables.includes("workspace_members") ? `  union all
  select 6, case when count(*) = 0 then 'PASS workspace 1 membership matches agency_profiles (' || (select count(*) from public.agency_profiles) || ' people)'
    else 'FAIL workspace 1 membership differs from agency_profiles for ' || count(*) || ' people: ' || string_agg(coalesce(p.email, m.user_id::text), ', ') end
  from public.agency_profiles p
  full join (select * from public.workspace_members where workspace_id = '00000000-0000-0000-0000-000000000001') m on m.user_id = p.id
  where p.id is null or m.user_id is null
     or (p.role, p.status, p.client_record_id, p.customer_owner) is distinct from (m.role, m.status, m.client_record_id, m.customer_owner)
  union all
  select 7, case when count(*) filter (where readable) = 3 and bool_and(readable = (column_name in ('id', 'name', 'slug')))
      and not has_table_privilege('authenticated', 'public.workspaces', 'SELECT')
    then 'PASS signed-in people can read only id, name and slug of workspaces (no plan, trial end or status)'
    else 'FAIL signed-in people can read these workspaces columns: ' || coalesce(string_agg(column_name, ', ' order by column_name) filter (where readable), 'none')
      || case when has_table_privilege('authenticated', 'public.workspaces', 'SELECT') then ' (and the whole table)' else '' end || '. Only id, name and slug are allowed.' end
  from (select c.column_name, has_column_privilege('authenticated', 'public.workspaces', c.column_name, 'SELECT') as readable
        from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'workspaces') cols
` : ""}${list.some((item) => item.name === WORKSPACE_COLUMNS_MIGRATION) ? `  union all
  select 8, case when count(*) filter (where not has_column) = 0 and sum(outside) = 0
      then 'PASS every row of the ${WORKSPACE_TABLES.length} workspace tables is in workspace 1 (' || sum(total) || ' rows)'
    when count(*) filter (where not has_column) > 0
      then 'FAIL these tables have no workspace_id: ' || string_agg(name, ', ') filter (where not has_column)
    else 'FAIL rows outside workspace 1: ' || string_agg(name || ' ' || outside, ', ') filter (where outside > 0) end
  from (
${WORKSPACE_TABLES.map((table) => `    select ${quote(table)} as name, true as has_column, count(*) as total, count(*) filter (where workspace_id <> '00000000-0000-0000-0000-000000000001') as outside from public.${table}`).join("\n    union all\n")}
  ) t
  union all
  select 9, case when count(*) = 0 then 'PASS the workspace guard is on all ${WORKSPACE_TABLES.length} tables, and the workspace name follows Settings'
    else 'FAIL missing: ' || string_agg(name, ', ') end
  from (
    select e.name || '_00_workspace_guard' as name from unnest(${textArray(WORKSPACE_TABLES)}) as e(name)
    where not exists (select 1 from pg_trigger g where g.tgrelid = to_regclass('public.' || e.name) and g.tgname = e.name || '_00_workspace_guard' and g.tgenabled <> 'D')
    union all
    select 'agency_records_sync_workspace_name' where not exists (select 1 from pg_trigger where tgname = 'agency_records_sync_workspace_name' and tgenabled <> 'D')
  ) missing
` : ""}${list.some((item) => item.name === WORKSPACE_UNIQUE_RULES_MIGRATION) ? `  union all
  select 10, case when count(*) filter (where not per_workspace) = 0
      and not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'agency_records_one_running_timer' and indexdef like '%workspace_id%')
    then 'PASS the ${WORKSPACE_UNIQUE_RULES.length} unique rules count per workspace; one running timer per person across all workspaces'
    else 'FAIL not per workspace yet: ' || coalesce(string_agg(name, ', ') filter (where not per_workspace), 'agency_records_one_running_timer should not be') end
  from (
    select e.name, coalesce(bool_or(i.indexdef ~ 'USING btree \\(workspace_id, '), false) as per_workspace
    from unnest(${textArray(WORKSPACE_UNIQUE_RULES)}) as e(name)
    left join pg_indexes i on i.schemaname = 'public' and i.indexname = e.name
    group by e.name
  ) rules
` : ""}${list.some((item) => item.name === WORKSPACE_KEYS_MIGRATION) ? `  union all
  select 30, case when count(*) = 0 then 'PASS the ${Object.keys(WORKSPACE_KEYS).length} tables have their per-workspace primary keys, and their old keys as unique rules'
    else 'FAIL keys not as expected: ' || string_agg(name, ', ' order by name) end
  from (
${Object.entries(WORKSPACE_KEYS).map(([table, [primary, old]]) => `    select ${quote(table)} as name where coalesce(pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.${table}'::regclass and contype = 'p')), '') <> ${quote(`PRIMARY KEY (${primary.join(", ")})`)}
       or coalesce(pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.${table}'::regclass and conname = '${table}_old_key')), '') <> ${quote(`UNIQUE (${old.join(", ")})`)}`).join("\n    union all\n")}
  ) wrong
` : ""}${list.some((item) => item.name === WORKSPACE_ROLES_MIGRATION) ? `  union all
  select 31, case
    when (select status from public.workspaces where id = '00000000-0000-0000-0000-000000000001') not in ('active', 'trial')
      then 'FAIL workspace 1 is ' || (select status from public.workspaces where id = '00000000-0000-0000-0000-000000000001') || ': everyone in it would be shut out once the access rules check the workspace'
    when not exists (select 1 from pg_trigger where tgname = 'workspaces_protect_workspace_one' and tgenabled <> 'D')
      then 'FAIL workspace 1 is not protected from being suspended or closed by accident'
    when to_regclass('public.workspace_members_one_customer_owner_per_client') is null
      then 'FAIL workspace_members has no one-owner-per-client rule'
    when (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('is_active_agency_member', 'is_agency_admin', 'is_active_agency_staff', 'is_active_agency_customer', 'current_portal_client_id', 'is_active_portal_client_owner') and prosrc like '%workspace_members%') <> 6
      then 'FAIL not every old role check reads workspace 1''s membership'
    else 'PASS the role checks read workspace 1''s membership; workspace 1 is ' || (select status from public.workspaces where id = '00000000-0000-0000-0000-000000000001') || ' and protected; one owner per client in workspace_members' end
` : ""}${list.some((item) => item.name === POLICY_SPEED_MIGRATION) ? `  union all
  select 32, case when count(*) = 0 then 'PASS every access rule runs its role checks once per query, as (select ...)'
    else 'FAIL access rules that run a role check once per row (not as (select ...)): ' || string_agg(name, ', ' order by name) end
  from (
    select schemaname || '.' || tablename || ' ' || policyname as name
    from pg_policies
    where (schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects'))
      and regexp_replace(coalesce(qual, '') || ' ' || coalesce(with_check, ''), '\\( SELECT [a-z_.]+\\(\\) AS [a-z_]+\\)', '', 'g')
        ~ '(^|[^a-z_.])(auth\\.uid|is_agency_admin|is_active_agency_staff|is_active_agency_customer|is_active_agency_member|current_portal_client_id)\\(\\)'
  ) slow
` : ""}${list.some((item) => item.name === TABLE_RIGHTS_MIGRATION) ? `  union all
  select 33, case when count(*) = 0 then 'PASS anon and authenticated hold exactly the rights the migrations grant on public, and get none automatically'
    else 'FAIL rights not as the migrations grant: ' || string_agg(name, ', ' order by name) end
  from (
    select 'extra ' || line as name from (${RIGHTS_LISTING_SQL}) r where line <> all (${textArray(TABLE_RIGHTS)})
    union all
    select 'missing ' || e.line from unnest(${textArray(TABLE_RIGHTS)}) as e(line)
    where e.line not in (select line from (${RIGHTS_LISTING_SQL}) r)
    union all
    select 'automatic ' || d.defaclobjtype::text || ' for ' || coalesce(nullif(pg_get_userbyid(a.grantee), ''), 'PUBLIC')
    from pg_default_acl d, aclexplode(d.defaclacl) a
    where pg_get_userbyid(d.defaclrole) = current_user
      and (pg_get_userbyid(a.grantee) in ('anon', 'authenticated') or (a.grantee = 0 and d.defaclobjtype = 'f'))
  ) wrong
` : ""}${list.some((item) => item.name === WORKSPACE_RULES_MIGRATION) ? `  union all
  select 34, case
    when to_regprocedure('public.my_workspace_ids()') is null then 'FAIL the workspace helpers are missing (my_workspace_ids)'
    when exists (select 1 from pg_policies where schemaname = 'public'
        and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~ '(is_agency_admin|is_active_agency_staff|is_active_agency_customer|is_active_agency_member|current_portal_client_id|is_active_portal_client_owner)\\(')
      then 'FAIL access rules that still use the workspace 1 role checks: ' || (select string_agg(tablename || ' ' || policyname, ', ' order by tablename, policyname) from pg_policies where schemaname = 'public'
        and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~ '(is_agency_admin|is_active_agency_staff|is_active_agency_customer|is_active_agency_member|current_portal_client_id|is_active_portal_client_owner)\\(')
    when (select prosrc from pg_proc where oid = 'public.workspace_row_guard()'::regprocedure) not like '%workspace_one_only%'
      or (select prosrc from pg_proc where oid = 'public.workspace_row_guard()'::regprocedure) not like '%workspace_read_only%'
      then 'FAIL the browser lock (workspace 1 only, and writable) is not in workspace_row_guard'
    else 'PASS every access rule checks the row''s workspace; browser saves still only in workspace 1, and only while it can be saved to' end
` : ""}  union all
  select 20, case when (select count(*) from auth.users where lower(email) not like '%@example.com') = 0
    then 'PASS every login is a test login (@example.com)'
    else 'FAIL logins that are not test logins: ' || (select string_agg(email, ', ') from auth.users where lower(email) not like '%@example.com') end
  union all
  select 20 + row_number() over (order by t.email),
    case when p.id is null then 'FAIL login ' || t.email || ' is missing'
      when (select sample_loaded_at from marker) is null then 'INFO login ' || t.email || ' exists; sample data not loaded yet'
      when p.role = t.role and p.status = 'active' then 'PASS ' || t.email || ' is an active ' || case t.role when 'user' then 'staff member' else t.role end
      else 'FAIL ' || t.email || ' is ' || p.role || '/' || p.status || ', expected an active ' || case t.role when 'user' then 'staff member' else t.role end end
  from test_logins t left join public.agency_profiles p on lower(p.email) = t.email
  union all
  select 40, case when (select sample_loaded_at from marker) is null then 'INFO sample data not loaded yet'
    when (select count(*) from public.agency_records where payload ->> 'sample_group' = 'A') >= 20
     and (select count(*) from public.agency_records where payload ->> 'sample_group' = 'B') >= 20
    then 'PASS sample data: ' || (select count(*) from public.agency_records where payload ? 'sample_group') || ' records in groups A and B'
    else 'FAIL sample data is incomplete' end
  union all
  select 41, case when (select count(*) from public.agency_records where entity in ('Client', 'Lead')
      and payload ? 'email' and lower(payload ->> 'email') not like '%@example.com') = 0
    then 'PASS no client or lead email outside @example.com'
    else 'FAIL a client or lead has a real-looking email' end
)
select result as "Agency OS test copy check" from checks order by n;
`;
}
