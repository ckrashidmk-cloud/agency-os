// The test copy's SQL files (supabase/test-copy): built from the migrations, and each one
// refuses to run on a database that looks like the live one, before changing anything.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addPeople, as, migratedDatabase, supabaseDatabase } from "@/test/pgDatabase";
import { TEST_COPY_DIR, buildCheckSql, buildSetupSql, migrationBuckets, migrationTables, migrations } from "../../scripts/testCopy.mjs";

const file = (name) => readFileSync(resolve(TEST_COPY_DIR, name), "utf8");
const SETUP = file("setup.sql");
const SAMPLE = file("sample-data.sql");
const CHECK = file("check.sql");

const TEST_LOGINS = ["test-admin", "test-manager", "test-staff1", "test-staff2", "test-customer1", "test-customer2"];
const SLOW = 120000;

/** Run a whole file as the SQL editor does (as the database owner). Returns the error text, or "". */
async function run(db, sql) {
  await as(db, null);
  try {
    await db.exec(sql);
    return "";
  } catch (error) {
    await db.exec("rollback").catch(() => {});
    return error.message;
  }
}

/** Everything a file could change: schemas, tables, functions, rows, logins, buckets. */
async function snapshot(db) {
  await as(db, null);
  const { rows } = await db.query(`
    select
      (select string_agg(nspname, ',' order by nspname) from pg_namespace) as schemas,
      (select string_agg(schemaname || '.' || tablename, ',' order by 1) from pg_tables) as tables,
      (select count(*) from pg_proc) as functions,
      (select count(*) from pg_trigger) as triggers,
      (select count(*) from pg_policies) as policies,
      (select md5(coalesce(string_agg(id::text || email, ',' order by id), '')) from auth.users) as logins,
      (select md5(coalesce(string_agg(id || public::text, ',' order by id), '')) from storage.buckets) as buckets,
      (select to_regclass('public.agency_records') is not null) as has_records
  `);
  const { has_records: hasRecords, ...state } = rows[0];
  if (hasRecords) {
    const records = await db.query("select md5(coalesce(string_agg(entity || record_id || payload::text, ',' order by entity, record_id), '')) as records from public.agency_records");
    state.records = records.rows[0].records;
  }
  return state;
}

/** Logins as Supabase's "Add user" makes them (the sign-up trigger then runs). */
async function addTestLogins(db, names = TEST_LOGINS) {
  await as(db, null);
  for (const name of names) {
    await db.query("insert into auth.users (email, email_confirmed_at, raw_app_meta_data) values ($1, now(), '{\"provider\":\"email\"}')", [`${name}@example.com`]);
  }
}

const checkLines = async (db) => {
  await as(db, null);
  const statements = CHECK.split("$guard$;");
  await db.exec(`${statements[0]}$guard$;`);
  const { rows } = await db.query(statements[1]);
  return rows.map((row) => row["Agency OS test copy check"]);
};

describe("the test-copy files are built from the migrations", () => {
  it("setup.sql and check.sql are exactly what the migrations build today (run npm run test-copy:build)", () => {
    expect(SETUP).toBe(buildSetupSql());
    expect(CHECK).toBe(buildCheckSql());
  });

  it("setup.sql holds every migration, oldest first, in one transaction", () => {
    let at = SETUP.indexOf("begin;");
    expect(at).toBeGreaterThan(-1);
    for (const { name, sql } of migrations()) {
      const next = SETUP.indexOf(sql.trimEnd(), at);
      expect(next, name).toBeGreaterThan(at);
      at = next;
    }
    expect(SETUP.indexOf("commit;", at)).toBeGreaterThan(at);
  });

  it("knows the 4 storage buckets and whether each is public, from the migrations", () => {
    expect(migrationBuckets()).toEqual({
      "agency-assets": true,
      "agency-branding": true,
      "agency-customer-files": false,
      "agency-files": false,
    });
  });

  it("the guard comes before anything that changes the database", () => {
    const guardEnd = SETUP.indexOf("$guard$;");
    const firstChange = SETUP.search(/\n(create|insert|alter|drop|update|delete|grant|revoke) /i);
    expect(guardEnd).toBeGreaterThan(0);
    expect(firstChange).toBeGreaterThan(guardEnd);
    expect(SAMPLE.indexOf("$guard$;")).toBeGreaterThan(0);
    expect(SAMPLE.search(/\n\s*(create|insert|alter|drop|update|delete|grant|revoke|perform) /i)).toBeGreaterThan(SAMPLE.indexOf("$guard$;"));
    // check.sql changes nothing at all: a guard, then one read-only query.
    expect(CHECK.indexOf("$guard$;")).toBeGreaterThan(0);
    expect(CHECK.search(/\n\s*(create|insert|alter|drop|update|delete|grant|revoke|perform|begin|commit) /i)).toBe(-1);
  });
});

describe("on a database that looks like the live one, every file refuses and changes nothing", () => {
  let live;
  let before;
  beforeAll(async () => {
    live = await migratedDatabase();
    await addPeople(live, { boss: { role: "admin" }, worker: { role: "user", manager: "boss" }, buyer: { role: "customer" } });
    await as(live, null);
    await live.query(`insert into public.agency_records (entity, record_id, payload) values
      ('Invoice', 'real-1', '{"id":"real-1","invoice_number":"INV/2026-27/001","total_amount":50000}'),
      ('Task', 'real-task', '{"id":"real-task","title":"Real work","status":"todo"}')`);
    before = await snapshot(live);
  }, SLOW);

  it("setup.sql stops: the database already has tables", async () => {
    const error = await run(live, SETUP);
    expect(error).toMatch(/^STOPPED: this database already has tables \(.*agency_records.*\)/);
    expect(error).toMatch(/Nothing was changed/);
    expect(await snapshot(live)).toEqual(before);
  });

  it("sample-data.sql stops: no test-copy marker", async () => {
    const error = await run(live, SAMPLE);
    expect(error).toMatch(/^STOPPED: this is not the Agency OS test copy/);
    expect(await snapshot(live)).toEqual(before);
  });

  it("check.sql stops: no test-copy marker", async () => {
    const error = await run(live, CHECK);
    expect(error).toMatch(/^STOPPED: this is not the Agency OS test copy/);
    expect(await snapshot(live)).toEqual(before);
  });
});

describe("setup.sql also stops on a project that is not new and empty", () => {
  it("one business table is enough (agency_records alone)", async () => {
    const db = await supabaseDatabase();
    await db.exec("create table public.agency_records (entity text, record_id text, payload jsonb)");
    const before = await snapshot(db);
    expect(await run(db, SETUP)).toMatch(/^STOPPED: this database already has tables \(agency_records\)/);
    expect(await snapshot(db)).toEqual(before);
  }, SLOW);

  it("the app's storage buckets already there", async () => {
    const db = await supabaseDatabase();
    await db.exec("insert into storage.buckets (id, name, public) values ('agency-files', 'agency-files', false)");
    const before = await snapshot(db);
    expect(await run(db, SETUP)).toMatch(/^STOPPED: this project already has the app's storage buckets \(agency-files\)/);
    expect(await snapshot(db)).toEqual(before);
  }, SLOW);

  it("a login already there", async () => {
    const db = await supabaseDatabase();
    await addTestLogins(db, ["someone"]);
    const before = await snapshot(db);
    expect(await run(db, SETUP)).toMatch(/^STOPPED: this project already has 1 login\(s\)/);
    expect(await snapshot(db)).toEqual(before);
  }, SLOW);

  it("a test-copy marker already there (no tables)", async () => {
    const db = await supabaseDatabase();
    await db.exec("create schema test_copy");
    const before = await snapshot(db);
    expect(await run(db, SETUP)).toMatch(/^STOPPED: setup.sql has already run on this project/);
    expect(await snapshot(db)).toEqual(before);
  }, SLOW);
});

describe("on a new, empty test project", () => {
  let db;
  beforeAll(async () => {
    db = await supabaseDatabase();
    const error = await run(db, SETUP);
    if (error) throw new Error(`setup.sql failed: ${error}`);
  }, SLOW);

  it("setup.sql creates every table and the marker", async () => {
    await as(db, null);
    for (const table of migrationTables()) {
      const { rows } = await db.query("select to_regclass($1) as found", [`public.${table}`]);
      expect(rows[0].found, table).not.toBeNull();
    }
    const { rows } = await db.query("select label, array_length(migrations, 1) as count, sample_loaded_at from test_copy.marker");
    expect(rows).toEqual([{ label: "agency-os-test", count: migrations().length, sample_loaded_at: null }]);
  });

  it("setup.sql creates the 4 storage buckets, private or public as the migrations say", async () => {
    await as(db, null);
    const { rows } = await db.query("select id, public from storage.buckets order by id");
    expect(rows).toEqual([
      { id: "agency-assets", public: true },
      { id: "agency-branding", public: true },
      { id: "agency-customer-files", public: false },
      { id: "agency-files", public: false },
    ]);
  });

  it("the app cannot read the marker", async () => {
    const [admin] = await (async () => { await addTestLogins(db, ["marker-probe"]); const { rows } = await db.query("select id from auth.users where email = 'marker-probe@example.com'"); return [rows[0].id]; })();
    await as(db, admin);
    await expect(db.query("select * from test_copy.marker")).rejects.toThrow(/permission denied/);
    await as(db, null);
    await db.query("delete from auth.users where id = $1", [admin]);
  });

  it("setup.sql run a second time stops and changes nothing", async () => {
    const before = await snapshot(db);
    expect(await run(db, SETUP)).toMatch(/^STOPPED/);
    expect(await snapshot(db)).toEqual(before);
  });

  it("check.sql before the sample data: no FAIL, sample lines say INFO", async () => {
    await addTestLogins(db);
    const lines = await checkLines(db);
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(lines.some((line) => line.startsWith("INFO sample data not loaded yet"))).toBe(true);
  });

  it("sample-data.sql stops when a test login is missing, and changes nothing", async () => {
    const fresh = await supabaseDatabase();
    await run(fresh, SETUP);
    await addTestLogins(fresh, ["test-admin", "test-staff1"]);
    const before = await snapshot(fresh);
    const error = await run(fresh, SAMPLE);
    expect(error).toMatch(/^STOPPED: add these test logins first/);
    expect(error).toContain("test-manager@example.com");
    expect(error).toContain("test-customer2@example.com");
    expect(await snapshot(fresh)).toEqual(before);
  }, SLOW);

  it("sample-data.sql loads two groups of records and the six people, and check.sql then says PASS on every line", async () => {
    expect(await run(db, SAMPLE)).toBe("");
    const lines = await checkLines(db);
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.filter((line) => !line.startsWith("PASS"))).toEqual([]);
  });

  it("the sample people have the right access: each customer sees only their own company's portal copy, the admin sees all", async () => {
    await as(db, null);
    const { rows: people } = await db.query("select email, id from auth.users where email like 'test-%@example.com'");
    const id = Object.fromEntries(people.map((row) => [row.email.split("@")[0], row.id]));

    const portal = async (person) => {
      await as(db, id[person]);
      const { rows } = await db.query("select entity, payload ->> 'client_id' as client from public.agency_records order by 1, 2");
      return rows;
    };
    // A customer reads only their own company's portal copy: no clients, tasks, invoices or staff.
    const one = await portal("test-customer1");
    expect(one.length).toBeGreaterThan(0);
    expect(one.filter((row) => row.entity !== "PortalService").every((row) => row.client === "sample-a-client-1")).toBe(true);
    expect(one.map((row) => row.entity)).toContain("ClientPortalProfile");
    expect(one.some((row) => ["Client", "Task", "Invoice", "User", "TimeLog", "Lead"].includes(row.entity))).toBe(false);
    const two = await portal("test-customer2");
    expect(two.filter((row) => row.entity !== "PortalService").every((row) => row.client === "sample-b-client-1")).toBe(true);
    expect(two.map((row) => row.entity)).toContain("ClientPortalProfile");

    await as(db, id["test-admin"]);
    const all = await db.query("select count(*)::int as n from public.agency_records where entity = 'Client'");
    expect(all.rows[0].n).toBe(6);
    await as(db, null);
  });

  it("every sample record is in group A or B, with enough of each kind for the two-agency tests", async () => {
    await as(db, null);
    const { rows } = await db.query(`select payload ->> 'sample_group' as grp, entity, count(*)::int as n
      from public.agency_records where payload ? 'sample_group' group by 1, 2 order by 1, 2`);
    const kinds = (grp) => rows.filter((row) => row.grp === grp).map((row) => row.entity);
    for (const kind of ["Client", "Project", "Task", "TimeLog", "Invoice", "Proposal", "Income", "Expense", "Lead", "SocialPost", "Service"]) {
      expect(kinds("A"), `A ${kind}`).toContain(kind);
      expect(kinds("B"), `B ${kind}`).toContain(kind);
    }
  });

  it("sample-data.sql run a second time stops and changes nothing", async () => {
    const before = await snapshot(db);
    expect(await run(db, SAMPLE)).toMatch(/^STOPPED: the sample data is already loaded/);
    expect(await snapshot(db)).toEqual(before);
  });
  it("check.sql says FAIL when service_role (the Edge Functions) has no access to the tables, and names them", async () => {
    // Like a new Supabase project that gives no automatic table access: only one table left granted.
    await as(db, null);
    await db.exec(`revoke all on all tables in schema public from service_role;
      grant select, insert, update, delete on public.agency_records to service_role;
      revoke update on public.notifications from service_role;`);
    try {
      const line = (await checkLines(db)).find((text) => text.includes("service_role (used by the Edge Functions)"));
      const total = migrationTables().length;
      expect(line.startsWith(`FAIL service_role (used by the Edge Functions) lacks access to ${total - 1} of ${total} tables, so the Edge Functions would fail: `)).toBe(true);
      expect(line).toContain("agency_profiles (no SELECT/INSERT/UPDATE/DELETE)");
      expect(line).not.toContain("agency_records");
      expect(line).toMatch(/Grant it access before going on\.$/);

      await db.exec("revoke usage on schema public from public, service_role");
      expect((await checkLines(db)).find((text) => text.includes("service_role (used by"))).toMatch(/^FAIL service_role .* cannot use the public schema/);
    } finally {
      await db.exec(`grant usage on schema public to public, service_role;
        grant select, insert, update, delete on all tables in schema public to service_role;`);
    }
    expect((await checkLines(db)).filter((text) => !text.startsWith("PASS"))).toEqual([]);
  });
  it("check.sql says FAIL when signed-in people can read workspaces' plan, trial end or status", async () => {
    await as(db, null);
    await db.exec("grant select on public.workspaces to authenticated");
    try {
      const line = (await checkLines(db)).find((text) => text.includes("workspaces columns") || text.includes("only id, name and slug"));
      expect(line).toMatch(/^FAIL signed-in people can read these workspaces columns: .*plan.*status.*trial_ends_at.* \(and the whole table\)\. Only id, name and slug are allowed\.$/);
    } finally {
      await db.exec("revoke all on public.workspaces from authenticated; grant select (id, name, slug) on public.workspaces to authenticated;");
    }
    expect((await checkLines(db)).filter((text) => !text.startsWith("PASS"))).toEqual([]);
  });

  it("check.sql says FAIL for a row outside workspace 1, a missing workspace guard, or a unique rule not per workspace", async () => {
    await as(db, null);
    const lines = async () => (await checkLines(db)).filter((text) => !text.startsWith("PASS"));
    await db.exec(`insert into public.workspaces (id, name, slug, status) values ('00000000-0000-0000-0000-0000000000b2', 'Agency B', 'agency-b', 'trial');
      insert into public.agency_records (workspace_id, entity, record_id, payload) values ('00000000-0000-0000-0000-0000000000b2', 'Note', 'in-b', '{}');`);
    expect(await lines()).toEqual(["FAIL rows outside workspace 1: agency_records 1"]);
    await db.exec("delete from public.agency_records where record_id = 'in-b'; delete from public.workspaces where slug = 'agency-b';");
    await db.exec("alter table public.notifications disable trigger notifications_00_workspace_guard");
    expect(await lines()).toEqual(["FAIL missing: notifications_00_workspace_guard"]);
    await db.exec("alter table public.notifications enable trigger notifications_00_workspace_guard");
    await db.exec(`alter index public.agency_records_unique_invoice_number rename to keep_invoice_rule;
      create unique index agency_records_unique_invoice_number on public.agency_records ((payload ->> 'invoice_number')) where entity = 'Invoice';`);
    try {
      expect(await lines()).toEqual(["FAIL not per workspace yet: agency_records_unique_invoice_number"]);
    } finally {
      await db.exec("drop index public.agency_records_unique_invoice_number; alter index public.keep_invoice_rule rename to agency_records_unique_invoice_number;");
    }
    expect(await lines()).toEqual([]);
  });

  it("check.sql says FAIL for a key not per workspace, workspace 1 suspended, or a role check not reading membership", async () => {
    await as(db, null);
    const lines = async () => (await checkLines(db)).filter((text) => !text.startsWith("PASS"));
    await db.exec("alter table public.notification_settings drop constraint notification_settings_old_key");
    expect(await lines()).toEqual(["FAIL keys not as expected: notification_settings"]);
    await db.exec("alter table public.notification_settings add constraint notification_settings_old_key unique (user_id)");
    await db.exec("begin; select set_config('agency.workspace_one_status', 'suspended', true); update public.workspaces set status = 'suspended' where id = '00000000-0000-0000-0000-000000000001'; commit;");
    expect(await lines()).toEqual(["FAIL workspace 1 is suspended: everyone in it would be shut out once the access rules check the workspace"]);
    await db.exec("update public.workspaces set status = 'active' where id = '00000000-0000-0000-0000-000000000001'");
    const [{ src }] = (await db.query("select prosrc as src from pg_proc where proname = 'is_agency_admin' and pronamespace = 'public'::regnamespace")).rows;
    await db.exec("create or replace function public.is_agency_admin() returns boolean language sql stable security definer set search_path = public as $$ select false $$");
    try {
      expect(await lines()).toEqual(["FAIL not every old role check reads workspace 1's membership"]);
    } finally {
      await db.exec(`create or replace function public.is_agency_admin() returns boolean language sql stable security definer set search_path = public as $body$${src}$body$`);
    }
    expect(await lines()).toEqual([]);
  });

  it("check.sql says FAIL for an access rule that runs a role check once per row", async () => {
    await as(db, null);
    const lines = async () => (await checkLines(db)).filter((text) => !text.startsWith("PASS"));
    expect(await lines()).toEqual([]);
    const [{ qual }] = (await db.query("select qual from pg_policies where policyname = 'notifications_read_own'")).rows;
    const [{ qual: filesQual }] = (await db.query("select qual from pg_policies where policyname = 'agency_files_read'")).rows;
    await db.exec("alter policy notifications_read_own on public.notifications using (recipient_id = auth.uid())");
    await db.exec("alter policy agency_files_read on storage.objects using (bucket_id = 'agency-files' and is_agency_admin())");
    try {
      expect(await lines()).toEqual(["FAIL access rules that run a role check once per row (not as (select ...)): public.notifications notifications_read_own, storage.objects agency_files_read"]);
    } finally {
      await db.exec(`alter policy notifications_read_own on public.notifications using (${qual})`);
      await db.exec(`alter policy agency_files_read on storage.objects using (${filesQual})`);
    }
    expect(await lines()).toEqual([]);
  });
});

describe("check.sql lines 33 and 34 (steps 0b and 7)", () => {
  // No logins or sample data here: only the lines these tests change are read.
  let db;
  beforeAll(async () => {
    db = await supabaseDatabase();
    const error = await run(db, SETUP);
    if (error) throw new Error(`setup.sql failed: ${error}`);
  }, SLOW);

  it("says FAIL for a right no migration grants, a missing right, or an automatic right", async () => {
    await as(db, null);
    const lines = async () => (await checkLines(db)).filter((text) => !text.startsWith("PASS") && !text.startsWith("INFO") && !/^FAIL login .* is missing$/.test(text));
    expect(await lines()).toEqual([]);
    await db.exec(`grant truncate on public.agency_records to authenticated; grant select on public.stripe_webhook_events to anon;
      revoke select on public.task_stage_events from authenticated;
      alter default privileges in schema public grant select on tables to anon;`);
    try {
      const found = await lines();
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/^FAIL rights not as the migrations grant: /);
      for (const part of ["extra agency_records authenticated TRUNCATE", "extra stripe_webhook_events anon SELECT", "missing task_stage_events authenticated SELECT", "automatic r for anon"]) {
        expect(found[0]).toContain(part);
      }
    } finally {
      await db.exec(`revoke truncate on public.agency_records from authenticated; revoke select on public.stripe_webhook_events from anon;
        grant select on public.task_stage_events to authenticated;
        alter default privileges in schema public revoke select on tables from anon;`);
    }
    expect(await lines()).toEqual([]);
  });

  it("says FAIL for an access rule that still uses a workspace 1 role check, or a guard without the lock", async () => {
    await as(db, null);
    const lines = async () => (await checkLines(db)).filter((text) => !text.startsWith("PASS") && !text.startsWith("INFO") && !/^FAIL login .* is missing$/.test(text));
    const [{ qual }] = (await db.query("select qual from pg_policies where policyname = 'staff_invitations_admin_read'")).rows;
    await db.exec("alter policy staff_invitations_admin_read on public.staff_invitations using ((select is_agency_admin()))");
    try {
      expect(await lines()).toEqual(["FAIL access rules that still use the workspace 1 role checks: staff_invitations staff_invitations_admin_read"]);
    } finally {
      await db.exec(`alter policy staff_invitations_admin_read on public.staff_invitations using (${qual})`);
    }
    const [{ d }] = (await db.query("select pg_get_functiondef('public.workspace_row_guard()'::regprocedure) as d")).rows;
    await db.exec(`create or replace function public.workspace_row_guard() returns trigger language plpgsql as $$ begin return new; end $$;`);
    try {
      expect(await lines()).toEqual(["FAIL the browser lock (workspace 1 only, and writable) is not in workspace_row_guard"]);
    } finally {
      await db.exec(d);
    }
    expect(await lines()).toEqual([]);
  });
});

describe("on a new project that gives no automatic table access", () => {
  let db;
  beforeAll(async () => {
    db = await supabaseDatabase();
    await as(db, null);
    // Like the test project: nothing is granted automatically on new tables, sequences or functions.
    await db.exec(`alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
      alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
      alter default privileges in schema public revoke all on functions from anon, authenticated, service_role;`);
    const error = await run(db, SETUP);
    if (error) throw new Error(`setup.sql failed: ${error}`);
  }, SLOW);

  it("setup.sql leaves service_role with access to every table, and check.sql says PASS for it", async () => {
    const lines = await checkLines(db);
    expect(lines.find((text) => text.includes("service_role (used by"))).toBe(
      `PASS service_role (used by the Edge Functions) can read, add, change and delete in all ${migrationTables().length} tables`);
    // No logins were added here, so only the "login … is missing" lines may say FAIL.
    expect(lines.filter((text) => text.startsWith("FAIL") && !/^FAIL login .* is missing$/.test(text))).toEqual([]);
    await as(db, null);
    const { rows } = await db.query(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and not has_function_privilege('service_role', p.oid, 'EXECUTE')`);
    expect(rows[0].n).toBe(0);
  });

  it("what is created later is open to service_role too, by default", async () => {
    await as(db, null);
    await db.exec(`create table public.later_table (id bigserial primary key);
      create function public.later_function() returns int language sql as 'select 1';`);
    const { rows } = await db.query(`select has_table_privilege('service_role', 'public.later_table', 'SELECT,INSERT,UPDATE,DELETE') as t_any,
      has_table_privilege('service_role', 'public.later_table', 'INSERT') and has_table_privilege('service_role', 'public.later_table', 'DELETE') as t,
      has_sequence_privilege('service_role', 'public.later_table_id_seq', 'USAGE') as s,
      has_function_privilege('service_role', 'public.later_function()', 'EXECUTE') as f,
      has_table_privilege('anon', 'public.later_table', 'SELECT') as anon_t,
      has_table_privilege('authenticated', 'public.later_table', 'SELECT') as auth_t`);
    expect(rows[0]).toEqual({ t_any: true, t: true, s: true, f: true, anon_t: false, auth_t: false });
    await db.exec("drop table public.later_table; drop function public.later_function();");
  });

  it("anon and authenticated keep only what the migrations grant them", async () => {
    await as(db, null);
    const { rows } = await db.query(`select
      has_table_privilege('authenticated', 'public.agency_records', 'SELECT') as auth_reads_records,
      has_table_privilege('authenticated', 'public.agency_records', 'TRUNCATE') as auth_truncates_records,
      has_table_privilege('anon', 'public.agency_records', 'SELECT') as anon_reads_records,
      has_table_privilege('anon', 'public.agency_profiles', 'SELECT') as anon_reads_profiles,
      has_table_privilege('authenticated', 'public.staff_invitations', 'INSERT') as auth_adds_invitations,
      has_table_privilege('authenticated', 'public.stripe_webhook_events', 'SELECT') as auth_reads_stripe,
      has_table_privilege('anon', 'public.stripe_webhook_events', 'SELECT') as anon_reads_stripe`);
    expect(rows[0]).toEqual({ auth_reads_records: true, auth_truncates_records: false, anon_reads_records: false,
      anon_reads_profiles: false, auth_adds_invitations: false, auth_reads_stripe: false, anon_reads_stripe: false });
  });
});
