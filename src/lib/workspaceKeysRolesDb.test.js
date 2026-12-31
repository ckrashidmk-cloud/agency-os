// Workspaces, steps 5 and 6 (20270124000000_workspace_keys.sql and
// 20270125000000_workspace_roles.sql), on a real Postgres:
//   * primary keys start with workspace_id; every old key is still a unique rule, so every
//     ON CONFLICT and upsert (database functions, app, Edge Functions, restore) works;
//   * no row changes; the app's saves give the same results before and after;
//   * the old role checks read workspace 1's membership and give the same answer as before
//     for every kind of person; if profile and membership differ, they refuse;
//   * changes of role take effect at once; workspace 1 cannot shut itself out by accident;
//   * one owner per client in workspace_members, per workspace;
//   * both migrations are safe to run twice, and one that stops part way changes nothing;
//   * the time step 5 takes with 50,000 records.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, addPeople, as, attempt, migratedDatabase, supabaseDatabase } from "@/test/pgDatabase";
import { PEOPLE, allCounts, appSaves, insertAs, record } from "@/test/workspaceScenario";
import { makeRecordsBackup } from "@/lib/backup";
import { buildRestoreSql, readBackup } from "../../scripts/restoreTestCopy.mjs";

const SLOW = 600000;
const STEP5 = "20270124000000_workspace_keys.sql";
const STEP6 = "20270125000000_workspace_roles.sql";
const WS1 = "00000000-0000-0000-0000-000000000001";
const WS2 = "00000000-0000-0000-0000-0000000000b2";
const NEW_KEYS = {
  agency_records: ["workspace_id", "entity", "record_id"],
  agency_email_settings: ["workspace_id"],
  agency_private_settings: ["workspace_id"],
  agency_remote_work_settings: ["workspace_id"],
  agency_number_sequences: ["workspace_id", "kind", "year"],
  agency_staff_availability: ["workspace_id", "staff_id"],
  agency_remote_work_profiles: ["workspace_id", "staff_id"],
  notification_settings: ["workspace_id", "user_id"],
  client_request_links: ["workspace_id", "client_id"],
  task_assignment_history: ["workspace_id", "task_id", "user_id"],
};

const OLD_KEYS = {
  agency_records: ["entity", "record_id"],
  agency_email_settings: ["id"],
  agency_private_settings: ["id"],
  agency_remote_work_settings: ["id"],
  agency_number_sequences: ["kind", "year"],
  agency_staff_availability: ["staff_id"],
  agency_remote_work_profiles: ["staff_id"],
  notification_settings: ["user_id"],
  client_request_links: ["client_id"],
  task_assignment_history: ["task_id", "user_id"],
};

const sql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");
const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql")).sort();

/** Every migration before `name`. */
async function databaseBefore(name) {
  const db = await supabaseDatabase();
  for (const file of migrationFiles().filter((item) => item < name)) await db.exec(sql(file));
  return db;
}

const query = async (db, text, params = []) => {
  await as(db, null);
  return (await db.query(text, params)).rows;
};

/** Every row of every table in public, workspace_id included. */
async function everyRow(db) {
  const tables = (await query(db, "select tablename from pg_tables where schemaname = 'public' order by 1")).map((row) => row.tablename);
  const out = {};
  for (const table of tables) out[table] = (await query(db, `select to_jsonb(t)::text as r from public.${table} t order by 1`)).map((row) => row.r);
  return out;
}

/** Primary key and unique rules of a table: { primary: [...], unique: { name: [...] } }. */
async function keysOf(db, table) {
  const rows = await query(db, `
    select c.conname, c.contype, array_agg(a.attname::text order by k.n) as columns
    from pg_constraint c
    cross join lateral unnest(c.conkey) with ordinality as k(attnum, n)
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
    where c.conrelid = ('public.' || $1)::regclass and c.contype in ('p', 'u')
    group by c.conname, c.contype order by c.conname`, [table]);
  return {
    primary: rows.find((row) => row.contype === "p")?.columns,
    primaryName: rows.find((row) => row.contype === "p")?.conname,
    unique: Object.fromEntries(rows.filter((row) => row.contype === "u").map((row) => [row.conname, row.columns])),
  };
}

describe("step 5 on today's data: new primary keys, the old keys kept, nothing else changed", () => {
  let db;
  let ids;
  let rowsBefore;
  let savesBefore;
  let seconds;

  beforeAll(async () => {
    db = await databaseBefore(STEP5);
    ids = await addPeople(db, PEOPLE);
    savesBefore = await appSaves(db, ids);
    rowsBefore = await everyRow(db);
    await as(db, null);
    const started = Date.now();
    await db.exec(sql(STEP5));
    seconds = (Date.now() - started) / 1000;
  }, SLOW);

  it("every table has its new primary key, and its old key as the unique rule <table>_old_key", async () => {
    for (const [table, columns] of Object.entries(NEW_KEYS)) {
      const keys = await keysOf(db, table);
      expect([table, keys.primary, keys.primaryName]).toEqual([table, columns, `${table}_pkey`]);
      expect([table, keys.unique[`${table}_old_key`]]).toEqual([table, OLD_KEYS[table]]);
    }
  });

  it("no row of any table changed, and no table gained or lost one", async () => {
    expect(await everyRow(db)).toEqual(rowsBefore);
    expect(seconds).toBeLessThan(60);
  });

  it("the single-row settings tables still hold one row in all (check (id) and id's unique rule)", async () => {
    for (const table of ["agency_email_settings", "agency_private_settings", "agency_remote_work_settings"]) {
      await as(db, null);
      await db.query(`insert into public.${table} (id) values (true) on conflict do nothing`);
      await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active') on conflict do nothing", [WS2]);
      const second = await attempt(db, `insert into public.${table} (workspace_id, id) values ($1, true)`, [WS2]);
      expect([table, second.code, second.error]).toEqual([table, "23505", expect.stringContaining(`${table}_old_key`)]);
      expect([table, (await attempt(db, `insert into public.${table} (workspace_id, id) values ($1, false)`, [WS2])).code]).toEqual([table, "23514"]);
    }
  });

  it("the live app's saves give the same results after steps 5 and 6", async () => {
    const after = await migratedDatabase();
    const people = await addPeople(after, PEOPLE);
    expect(await appSaves(after, people)).toEqual(savesBefore);
  }, SLOW);
});

describe("every ON CONFLICT and upsert still works after steps 5 and 6", () => {
  let db;
  let ids;
  beforeAll(async () => {
    db = await migratedDatabase();
    ids = await addPeople(db, PEOPLE);
    await appSaves(db, ids);
  }, SLOW);
  const server = (text, params) => as(db, null).then(() => attempt(db, text, params));
  const ok = (result) => expect(result.error).toBeUndefined();

  it("records: the database functions' (entity, record_id), and the upsert Edge Functions send (the primary key)", async () => {
    ok(await server(`insert into public.agency_records (entity, record_id, payload) values ('Client', 'test-client', '{"id":"test-client","company_name":"Again"}')
      on conflict (entity, record_id) do update set payload = public.agency_records.payload || excluded.payload`));
    // What PostgREST sends for supabase-js .upsert() with no onConflict: the primary key,
    // with workspace_id left out of the row (so its default, workspace 1).
    ok(await server(`insert into public.agency_records (entity, record_id, payload) values ('User', $1, '{"title":"From an Edge Function"}')
      on conflict (workspace_id, entity, record_id) do update set payload = public.agency_records.payload || excluded.payload`, [ids.staff]));
    expect(await query(db, "select payload ->> 'company_name' as a from public.agency_records where entity = 'Client' and record_id = 'test-client'")).toEqual([{ a: "Again" }]);
    expect(await query(db, "select count(*)::int as n, max(payload ->> 'title') as t from public.agency_records where entity = 'User' and record_id = $1", [ids.staff])).toEqual([{ n: 1, t: "From an Edge Function" }]);
  });

  it("numbering: (kind, year) keeps counting, from the same counter", async () => {
    await as(db, ids.admin);
    const numbers = [];
    for (let i = 0; i < 3; i += 1) numbers.push((await db.query("select public.next_invoice_number('invoice', 'INV', '2026-12-20') as n")).rows[0].n);
    expect(numbers).toEqual(["INV/2026-27/0003", "INV/2026-27/0004", "INV/2026-27/0005"]);
    expect(await query(db, "select count(*)::int as n from public.agency_number_sequences where kind like 'invoice%'")).toEqual([{ n: 1 }]);
  });

  it("sign-up: a new login gets its profile, User record, remote-work profile and availability; signing up again over an old User record updates it", async () => {
    await as(db, null);
    const [{ id }] = (await db.query("insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values ('signup@example.test', now(), '{\"full_name\":\"New Person\"}') returning id")).rows;
    for (const table of ["agency_profiles", "agency_remote_work_profiles", "agency_staff_availability"]) {
      const column = table === "agency_profiles" ? "id" : "staff_id";
      expect([table, await query(db, `select count(*)::int as n from public.${table} where ${column} = $1`, [id])]).toEqual([table, [{ n: 1 }]]);
    }
    expect(await query(db, "select payload ->> 'status' as s from public.agency_records where entity = 'User' and record_id = $1", [id])).toEqual([{ s: "pending" }]);
    const reused = "5b3d0b39-5f5e-4c4e-9d1f-1d0c6a0c0001";
    await db.query("insert into public.agency_records (entity, record_id, payload) values ('User', $1, '{\"job_title\":\"Kept\"}')", [reused]);
    ok(await server("insert into auth.users (id, email, email_confirmed_at) values ($1, 'again@example.test', now())", [reused]));
    expect(await query(db, "select payload ->> 'job_title' as j, payload ->> 'email' as e from public.agency_records where entity = 'User' and record_id = $1", [reused])).toEqual([{ j: "Kept", e: "again@example.test" }]);
  });

  it("availability and remote work: (staff_id) in the functions, and an admin saving a remote-work profile", async () => {
    await as(db, ids.admin);
    ok(await attempt(db, "select public.admin_save_remote_work_profile($1, '{\"availability\":\"busy\",\"work_mode\":\"remote\"}')", [ids.staff]));
    expect(await query(db, "select count(*)::int as n from public.agency_remote_work_profiles where staff_id = $1", [ids.staff])).toEqual([{ n: 1 }]);
    expect(await query(db, "select count(*)::int as n from public.agency_staff_availability where staff_id = $1", [ids.staff])).toEqual([{ n: 1 }]);
  });

  it("settings: bank details saved as the app does (upsert on the primary key) and as older code does (on conflict (id))", async () => {
    await as(db, ids.admin);
    ok(await attempt(db, "insert into public.agency_private_settings (id, bank_india) values (true, '{\"bank_name\":\"First\"}') on conflict (workspace_id) do update set bank_india = excluded.bank_india"));
    ok(await attempt(db, "insert into public.agency_private_settings (id, bank_india) values (true, '{\"bank_name\":\"Second\"}') on conflict (id) do update set bank_india = excluded.bank_india"));
    expect(await query(db, "select bank_india ->> 'bank_name' as b from public.agency_private_settings")).toEqual([{ b: "Second" }]);
  });

  it("notification settings: the app's upsert on user_id, twice", async () => {
    await as(db, ids.customer);
    for (const kinds of ["{}", "{task_assigned}"]) {
      ok(await attempt(db, "insert into public.notification_settings (user_id, off_kinds, updated_at) values (auth.uid(), $1, now()) on conflict (user_id) do update set off_kinds = excluded.off_kinds, updated_at = excluded.updated_at", [kinds]));
    }
    expect(await query(db, "select off_kinds from public.notification_settings where user_id = $1", [ids.customer])).toEqual([{ off_kinds: ["task_assigned"] }]);
  });

  it("request links: a new link twice, the same link, switching off; invitations still one open per email", async () => {
    await as(db, ids.admin);
    for (let i = 0; i < 2; i += 1) ok(await attempt(db, "select public.admin_new_request_link('test-client')"));
    ok(await attempt(db, "select public.admin_request_link('test-client')"));
    ok(await attempt(db, "select public.admin_set_request_link_enabled('test-client', true)"));
    expect(await query(db, "select count(*)::int as n from public.client_request_links where client_id = 'test-client'")).toEqual([{ n: 1 }]);
    const again = await server("insert into public.staff_invitations (email, role, invited_by, expires_at) values ('new@example.test', 'user', $1, now() + interval '1 day')", [ids.admin]);
    expect(again.code).toBe("23505");
  });

  it("task assignment history: reassigning a task records each person once", async () => {
    await as(db, ids.admin);
    ok(await attempt(db, "update public.agency_records set payload = payload || jsonb_build_object('assigned_to', $1::text), updated_at = now() where entity = 'Task' and record_id = 't1'", [ids.admin]));
    ok(await attempt(db, "update public.agency_records set payload = payload || jsonb_build_object('assigned_to', $1::text), updated_at = now() where entity = 'Task' and record_id = 't1'", [ids.staff]));
    expect(await query(db, "select count(*)::int as n from public.task_assignment_history where task_id = 't1'")).toEqual([{ n: 2 }]);
  });
});

// ---------------------------------------------------------------------------
// Step 6: the role checks
// ---------------------------------------------------------------------------

const KINDS = ["admin", "manager", "staff", "owner", "second", "pending", "inactive", "unverified", "google", "noProfile", "signedOut"];

/** The same people on any database: every kind of person the role checks tell apart. */
async function addEveryKind(db) {
  const ids = await addPeople(db, {
    admin: { role: "admin" }, manager: { role: "user" }, staff: { role: "user", manager: "manager" },
    owner: { role: "customer" }, second: { role: "customer" }, inactive: { role: "user" },
    unverified: { role: "user" }, google: { role: "admin" }, noProfile: { role: "user" },
  });
  await as(db, null);
  await db.query("update public.agency_profiles set customer_owner = true where id = $1", [ids.owner]);
  await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.inactive]);
  await db.query("update auth.users set email_confirmed_at = null where id = $1", [ids.unverified]);
  await db.query("update public.auth_security_settings set google_login_enabled = false where id = true");
  await db.query("delete from public.agency_profiles where id = $1", [ids.noProfile]);
  ids.pending = (await db.query("insert into auth.users (email, email_confirmed_at) values ('pending@example.test', now()) returning id")).rows[0].id;
  await insertAs(db, ids.admin, record("Task", "t1", { title: "T", client_id: "test-client", assigned_to: ids.staff, status: "todo" }));
  await insertAs(db, ids.admin, record("Lead", "lead-1", { name: "A lead", owner_id: ids.manager, stage: "new" }));
  return ids;
}

/** Signs in as this kind of person (signedOut: no sign-in at all, the anon role). */
async function signIn(db, ids, kind) {
  await db.exec("reset role");
  if (kind === "signedOut") {
    await db.query("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', false)");
    await db.exec("set role anon");
    return;
  }
  const provider = kind === "google" ? "google" : "email";
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: ids[kind], role: "authenticated", app_metadata: { provider } })]);
  await db.exec("set role authenticated");
}

const CHECKS = [
  "public.is_active_agency_member()",
  "public.is_agency_admin()",
  "public.is_active_agency_staff()",
  "public.is_active_agency_customer()",
  "public.current_portal_client_id()",
  "public.is_active_portal_client_owner('test-client')",
  "public.is_active_portal_client_owner('other-client')",
  "public.is_agency_manager_of($1::uuid)",
  "public.is_agency_team_task_assignment($1::text)",
  "public.can_read_record('Client', 'test-client')",
  "public.can_read_record('Task', 't1')",
  "public.is_agency_post_client_assignee('test-client')",
  "public.can_see_lead('lead-1')",
];

/** kind -> check -> answer (or the error), for every kind of person. */
async function answers(db, ids) {
  const out = {};
  for (const kind of KINDS) {
    out[kind] = {};
    for (const check of CHECKS) {
      await signIn(db, ids, kind);
      const result = await attempt(db, `select ${check} as v`, check.includes("$1") ? [ids.staff] : []);
      out[kind][check] = result.error ? `error: ${result.error}` : result.rows[0].v;
    }
  }
  await as(db, null);
  return out;
}

describe("step 6: the old role checks give the same answers, now from workspace 1's membership", () => {
  let before;
  let after;
  let afterIds;
  let db;

  beforeAll(async () => {
    const old = await databaseBefore(STEP6);
    before = await answers(old, await addEveryKind(old));
    db = await migratedDatabase();
    afterIds = await addEveryKind(db);
    after = await answers(db, afterIds);
  }, SLOW);

  it("for admin, manager, staff, customer owner, second customer, pending, inactive, unverified email, Google switched off, no profile and signed out", () => {
    expect(after).toEqual(before);
  });

  it("the answers are the right ones (so 'the same' is not 'the same mistake')", () => {
    const is = (kind, check) => after[kind][check];
    expect(is("admin", "public.is_agency_admin()")).toBe(true);
    expect(is("manager", "public.is_agency_manager_of($1::uuid)")).toBe(true);
    expect(is("staff", "public.is_active_agency_staff()")).toBe(true);
    expect(is("staff", "public.is_agency_admin()")).toBe(false);
    expect(is("owner", "public.current_portal_client_id()")).toBe("test-client");
    expect(is("owner", "public.is_active_portal_client_owner('test-client')")).toBe(true);
    expect(is("second", "public.is_active_agency_customer()")).toBe(true);
    expect(is("second", "public.is_active_portal_client_owner('test-client')")).toBe(false);
    for (const kind of ["pending", "inactive", "unverified", "google", "noProfile"]) expect([kind, is(kind, "public.is_active_agency_member()")]).toEqual([kind, false]);
    expect(is("signedOut", "public.is_active_agency_member()")).toBe(false);
    expect(is("signedOut", "public.is_active_agency_staff()")).toMatch(/^error: permission denied/);
  });

  it("the functions now read workspace_members", async () => {
    for (const name of ["is_active_agency_member", "is_agency_admin", "is_active_agency_staff", "is_active_agency_customer", "current_portal_client_id", "is_active_portal_client_owner"]) {
      const [{ src }] = await query(db, "select prosrc as src from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace", [name]);
      expect([name, /workspace_members/.test(src)]).toEqual([name, true]);
    }
  });

  it("a change of role, a deactivation and a removal count at once, in the same transaction", async () => {
    const check = async (kind, text) => { await signIn(db, afterIds, kind); return (await db.query(`select ${text} as v`)).rows[0].v; };
    await as(db, null);
    await db.exec("begin");
    await db.query("update public.agency_profiles set role = 'admin' where id = $1", [afterIds.staff]);
    expect(await check("staff", "public.is_agency_admin()")).toBe(true);
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [afterIds.staff]);
    expect(await check("staff", "public.is_active_agency_member()")).toBe(false);
    await as(db, null);
    await db.query("update public.agency_profiles set customer_owner = false where id = $1", [afterIds.owner]);
    expect(await check("owner", "public.is_active_portal_client_owner('test-client')")).toBe(false);
    await as(db, null);
    await db.query("delete from public.agency_profiles where id = $1", [afterIds.manager]);
    expect(await check("manager", "public.is_active_agency_staff()")).toBe(false);
    await as(db, null);
    await db.exec("rollback");
    expect(await check("staff", "public.is_agency_admin()")).toBe(false);
    expect(await check("manager", "public.is_active_agency_staff()")).toBe(true);
    await as(db, null);
  });

  it("if profile and membership ever differ, every check refuses: never grants", async () => {
    const check = async (kind, text) => { await signIn(db, afterIds, kind); return (await db.query(`select ${text} as v`)).rows[0].v; };
    await as(db, null);
    await db.exec("begin");
    // Membership says admin, the profile says staff.
    await db.query("update public.workspace_members set role = 'admin' where workspace_id = $1 and user_id = $2", [WS1, afterIds.staff]);
    expect(await check("staff", "public.is_agency_admin()")).toBe(false);
    expect(await check("staff", "public.is_active_agency_member()")).toBe(false);
    await as(db, null);
    // The profile says admin, the membership (copy switched off) still says staff.
    await db.query("update public.workspace_members set role = 'user' where workspace_id = $1 and user_id = $2", [WS1, afterIds.staff]);
    await db.exec("alter table public.agency_profiles disable trigger agency_profiles_sync_workspace_one");
    await db.query("update public.agency_profiles set role = 'admin' where id = $1", [afterIds.staff]);
    expect(await check("staff", "public.is_agency_admin()")).toBe(false);
    expect(await check("staff", "public.is_active_agency_staff()")).toBe(false);
    await as(db, null);
    // A customer whose membership names another client.
    await db.query("update workspace_members set client_record_id = 'other-client' where workspace_id = $1 and user_id = $2", [WS1, afterIds.second]);
    expect(await check("second", "public.current_portal_client_id()")).toBe(null);
    expect(await check("second", "public.is_active_agency_customer()")).toBe(false);
    await as(db, null);
    // No membership at all.
    await db.query("delete from public.workspace_members where workspace_id = $1 and user_id = $2", [WS1, afterIds.admin]);
    expect(await check("admin", "public.is_agency_admin()")).toBe(false);
    await as(db, null);
    await db.exec("rollback");
    expect(await check("admin", "public.is_agency_admin()")).toBe(true);
    await as(db, null);
  });

  it("workspace 1 cannot be suspended, closed, made read-only or removed by accident; on purpose it can, and the old checks do not look at it", async () => {
    await as(db, null);
    for (const status of ["suspended", "closed", "read_only", "pending_approval"]) {
      const changed = await attempt(db, "update public.workspaces set status = $1 where id = $2", [status, WS1]);
      expect([status, changed.code, changed.error]).toEqual([status, "42501", expect.stringContaining("would shut out everyone in it")]);
    }
    expect((await attempt(db, "delete from public.workspaces where id = $1", [WS1])).error).toMatch(/cannot be removed/);
    expect((await attempt(db, "update public.workspaces set status = 'trial' where id = $1", [WS1])).error).toBeUndefined();
    await db.exec("begin");
    await db.query("select set_config('agency.workspace_one_status', 'suspended', true)");
    await db.query("update public.workspaces set status = 'suspended' where id = $1", [WS1]);
    await signIn(db, afterIds, "admin");
    // Today's checks ignore the workspace's status: nobody is shut out now.
    expect((await db.query("select public.is_agency_admin() as v")).rows[0].v).toBe(true);
    // The step 2 helpers (which the access rules use from step 7) would say no.
    expect((await db.query("select public.is_workspace_admin($1) as v", [WS1])).rows[0].v).toBe(false);
    await as(db, null);
    await db.exec("rollback");
    await db.query("update public.workspaces set status = 'active' where id = $1", [WS1]);
    // Another workspace is not protected this way.
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active') on conflict do nothing", [WS2]);
    expect((await attempt(db, "update public.workspaces set status = 'suspended' where id = $1", [WS2])).error).toBeUndefined();
  });

  it("one owner per client in workspace_members, per workspace; the rule on agency_profiles stays", async () => {
    await as(db, null);
    const secondOwner = await attempt(db, "update public.agency_profiles set customer_owner = true where id = $1", [afterIds.second]);
    expect(secondOwner.error).toMatch(/agency_profiles_one_customer_owner_per_client/);
    const inMembers = await attempt(db, "update public.workspace_members set customer_owner = true where workspace_id = $1 and user_id = $2", [WS1, afterIds.second]);
    expect(inMembers.error).toMatch(/workspace_members_one_customer_owner_per_client/);
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active') on conflict do nothing", [WS2]);
    const elsewhere = await attempt(db, "insert into public.workspace_members (workspace_id, user_id, role, status, client_record_id, customer_owner) values ($1, $2, 'customer', 'active', 'test-client', true)", [WS2, afterIds.second]);
    expect(elsewhere.error).toBeUndefined();
  });

  it("the copy of all members (used after a restore) moves an owner from one person to another without tripping the rule", async () => {
    await as(db, null);
    await db.exec("alter table public.agency_profiles disable trigger agency_profiles_sync_workspace_one");
    await db.query("update public.agency_profiles set customer_owner = false where id = $1", [afterIds.owner]);
    await db.query("update public.agency_profiles set customer_owner = true where id = $1", [afterIds.second]);
    await db.exec("alter table public.agency_profiles enable trigger agency_profiles_sync_workspace_one");
    expect((await attempt(db, "select public.sync_workspace_one_members()")).error).toBeUndefined();
    expect(await query(db, "select user_id::text as u from public.workspace_members where workspace_id = $1 and customer_owner", [WS1])).toEqual([{ u: afterIds.second }]);
  });
});

describe("running steps 5 and 6 twice, stopping part way, and 50,000 records", () => {
  const shape = (db) => query(db, `
    select 'constraint' as kind, conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) as item from pg_constraint where connamespace = 'public'::regnamespace
    union all select 'index', indexdef from pg_indexes where schemaname = 'public'
    union all select 'function', p.oid::regprocedure::text || ' ' || md5(p.prosrc) || ' ' || coalesce(array_to_string(p.proacl, ','), '') from pg_proc p where p.pronamespace = 'public'::regnamespace
    union all select 'trigger', tgrelid::regclass::text || ' ' || tgname from pg_trigger where not tgisinternal
    order by 1, 2`);
  const stopAt = (db, tag, object) => db.exec(`
    create function public.test_stop_here() returns event_trigger language plpgsql as $$
    begin
      if exists (select 1 from pg_event_trigger_ddl_commands() where object_identity like '${object}%') then
        raise exception 'canceling statement due to lock timeout (test)';
      end if;
    end $$;
    create event trigger test_stop_here on ddl_command_end when tag in ('${tag}') execute function public.test_stop_here();`);
  const unstop = (db) => db.exec("drop event trigger test_stop_here; drop function public.test_stop_here();");

  it("a second run of each changes nothing", async () => {
    const db = await migratedDatabase();
    await appSaves(db, await addPeople(db, PEOPLE));
    const before = { shape: await shape(db), rows: await everyRow(db) };
    await as(db, null);
    await db.exec(sql(STEP5));
    await db.exec(sql(STEP6));
    expect(await shape(db)).toEqual(before.shape);
    expect(await everyRow(db)).toEqual(before.rows);
  }, SLOW);

  it("step 5 stopped at its 9th table changes no key and no row", async () => {
    const db = await databaseBefore(STEP5);
    await appSaves(db, await addPeople(db, PEOPLE));
    const before = { shape: await shape(db), rows: await everyRow(db) };
    await as(db, null);
    await stopAt(db, "ALTER TABLE", "public.client_request_links");
    await expect(db.exec(sql(STEP5))).rejects.toThrow(/lock timeout/);
    await unstop(db);
    expect(await shape(db)).toEqual(before.shape);
    expect(await everyRow(db)).toEqual(before.rows);
  }, SLOW);

  it("step 6 stopped at its last role check leaves every role check, index and trigger as it was", async () => {
    const db = await databaseBefore(STEP6);
    await appSaves(db, await addPeople(db, PEOPLE));
    const before = { shape: await shape(db), rows: await everyRow(db) };
    await as(db, null);
    await stopAt(db, "CREATE FUNCTION", "public.is_active_portal_client_owner(");
    await expect(db.exec(sql(STEP6))).rejects.toThrow(/lock timeout/);
    await unstop(db);
    expect(await shape(db)).toEqual(before.shape);
    expect(await everyRow(db)).toEqual(before.rows);
  }, SLOW);

  it("each stops with a clear message when run before the step it needs, or on keys it does not expect", async () => {
    const db = await databaseBefore("20270122000000_workspace_columns.sql");
    await expect(db.exec(sql(STEP5))).rejects.toThrow(/Run 20270122000000_workspace_columns.sql first/);
    const odd = await databaseBefore(STEP5);
    await odd.exec("alter table public.agency_number_sequences drop constraint agency_number_sequences_pkey; alter table public.agency_number_sequences add primary key (kind, year, workspace_id);");
    await expect(odd.exec(sql(STEP5))).rejects.toThrow(/primary key of agency_number_sequences is \(kind, year, workspace_id\)/);
  }, SLOW);

  it("both wait at most 5 seconds for a busy table", () => {
    expect(sql(STEP5)).toMatch(/perform set_config\('lock_timeout', '5s', true\);/);
    expect(sql(STEP6)).toMatch(/^select set_config\('lock_timeout', '5s', true\);$/m);
  });

  it("step 5 with 50,000 records: the time it takes, and every record kept", async () => {
    const db = await databaseBefore(STEP5);
    await addPeople(db, PEOPLE);
    await as(db, null);
    // Inserted with the app's rules switched off, as a restore does: only the volume matters here.
    await db.exec(`set session_replication_role = replica;
      insert into public.agency_records (entity, record_id, payload, created_at)
      select (array['Task', 'TimeLog', 'Client', 'Invoice', 'Expense'])[1 + g % 5], 'bulk-' || g,
        jsonb_build_object('id', 'bulk-' || g, 'title', 'Record ' || g, 'notes', repeat('x', 200)), now() - (g || ' minutes')::interval
      from generate_series(1, 50000) g;
      set session_replication_role = origin;`);
    const [{ n: count }] = await query(db, "select count(*)::int as n from public.agency_records");
    const [{ h: hash }] = await query(db, "select md5(string_agg(to_jsonb(r)::text, '' order by entity, record_id)) as h from public.agency_records r");
    const started = Date.now();
    await db.exec(sql(STEP5));
    const seconds = (Date.now() - started) / 1000;
    console.log(`STEP 5 TIME: ${seconds.toFixed(2)} s for ${count} records (PGlite, Postgres in WebAssembly)`);
    expect(count).toBeGreaterThanOrEqual(50000);
    expect(await query(db, "select count(*)::int as n from public.agency_records")).toEqual([{ n: count }]);
    expect(await query(db, "select md5(string_agg(to_jsonb(r)::text, '' order by entity, record_id)) as h from public.agency_records r")).toEqual([{ h: hash }]);
    expect(seconds).toBeLessThan(120);
  }, SLOW);
});

describe("backups and restore with the new keys", () => {
  let db;
  let ids;
  const rpcAs = (personId) => async (name, args = {}) => {
    await as(db, personId);
    const keys = Object.keys(args);
    const values = keys.map((key) => (args[key] && typeof args[key] === "object" ? JSON.stringify(args[key]) : args[key] ?? null));
    return (await db.query(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as result`, values)).rows[0].result;
  };
  const restore = async (backup) => {
    await as(db, null);
    try { await db.exec(buildRestoreSql(backup)); return ""; } catch (error) { await db.exec("rollback").catch(() => {}); return error.message; }
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    ids = await addPeople(db, PEOPLE);
    await appSaves(db, ids);
    await as(db, null);
    await db.exec("create schema test_copy; create table test_copy.marker (label text); insert into test_copy.marker values ('agency-os-test');");
  }, SLOW);

  it("a backup names the new keys, and restores them; one made before step 5 (old keys, with workspace_id) restores too", async () => {
    const backup = readBackup((await makeRecordsBackup({ rpc: rpcAs(ids.admin), createdBy: { id: ids.admin } })).bytes);
    for (const [table, columns] of Object.entries(NEW_KEYS)) {
      const entry = backup.tables.find((item) => item.name === table);
      if (entry) expect([table, entry.keys]).toEqual([table, columns]);
    }
    const before = await everyRow(db);
    const counts = await allCounts(db);
    expect(await restore(backup)).toBe("");
    expect(await allCounts(db)).toEqual(counts);
    const beforeStep5 = { ...backup, tables: backup.tables.map((table) => ({ ...table, keys: OLD_KEYS[table.name] || table.keys })) };
    expect(await restore(beforeStep5)).toBe("");
    const after = await everyRow(db);
    for (const table of backup.tables.map((item) => item.name)) expect([table, after[table]]).toEqual([table, before[table]]);
  }, SLOW);
});
