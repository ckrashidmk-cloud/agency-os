// Workspaces, steps 1 and 2 (supabase/migrations/20270121000000_workspaces.sql), on a
// real Postgres: workspace 1 copied from today's people and kept in step with them, the
// helpers for two workspaces (A = workspace 1, B a second one) with an admin, staff and a
// customer each, a freelancer in both and a customer of both, and the backup.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, addPeople, as, attempt, migratedDatabase, supabaseDatabase } from "@/test/pgDatabase";
import { makeRecordsBackup } from "@/lib/backup";
import { buildRestoreSql, readBackup } from "../../scripts/restoreTestCopy.mjs";

const SLOW = 180000;
const MIGRATION = "20270121000000_workspaces.sql";
const WS1 = "00000000-0000-0000-0000-000000000001";
const WS2 = "00000000-0000-0000-0000-0000000000b2";
const HELPERS = ["is_workspace_member", "is_workspace_staff", "is_workspace_admin", "is_workspace_customer"];
const TABLES = ["workspaces", "workspace_members", "platform_owners", "platform_audit"];
const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql")).sort();
const sql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");

/** Every migration before this one, so the copy can be seen working on existing data. */
async function databaseBeforeWorkspaces() {
  const db = await supabaseDatabase();
  for (const name of migrationFiles().filter((file) => file < MIGRATION)) await db.exec(sql(name));
  return db;
}

/** Workspace 1's members that differ from agency_profiles (empty = they match exactly). */
async function differences(db) {
  await as(db, null);
  const { rows } = await db.query(`
    select coalesce(p.id, m.user_id) as person, p.role as profile_role, m.role as member_role,
           p.status as profile_status, m.status as member_status
    from public.agency_profiles p
    full join (select * from public.workspace_members where workspace_id = $1) m on m.user_id = p.id
    where p.id is null or m.user_id is null
       or (p.role, p.status, p.client_record_id, p.customer_owner) is distinct from (m.role, m.status, m.client_record_id, m.customer_owner)`, [WS1]);
  return rows;
}

const count = async (db, table, where = "true", params = []) => {
  await as(db, null);
  return (await db.query(`select count(*)::int as n from public.${table} where ${where}`, params)).rows[0].n;
};

describe("step 1: workspace 1 copied from today's people", () => {
  let db;
  let ids;
  beforeAll(async () => {
    db = await databaseBeforeWorkspaces();
    ids = await addPeople(db, { admin: { role: "admin" }, staff: { role: "user", manager: "admin" }, client: { role: "customer" }, away: { role: "user" } });
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.away]);
    await db.query("insert into auth.users (email) values ('newcomer@example.test')");
    await db.query(`insert into public.agency_records (entity, record_id, payload, created_at) values
      ('WorkspaceSettings', 'ws-old', '{"workspace_name": "North Star ₹ ഡിസൈൻ Studio", "timezone": "Asia/Dubai", "default_currency": "AED"}', now() - interval '1 day'),
      ('WorkspaceSettings', 'ws-new', '{"workspace_name": "A newer duplicate"}', now())`);
    await db.exec(sql(MIGRATION));
  }, SLOW);

  it("workspace 1 has the fixed id, and its name, time zone and currency come from the oldest WorkspaceSettings", async () => {
    await as(db, null);
    const { rows } = await db.query("select id, name, slug, status, time_zone, default_currency, financial_year_start_month from public.workspaces");
    expect(rows).toEqual([{ id: WS1, name: "North Star ₹ ഡിസൈൻ Studio", slug: "north-star-studio", status: "active", time_zone: "Asia/Dubai", default_currency: "AED", financial_year_start_month: 4 }]);
  });

  it("membership matches agency_profiles exactly after the copy: roles, statuses, customer links, pending sign-ups", async () => {
    expect(await differences(db)).toEqual([]);
    expect(await count(db, "workspace_members")).toBe(await count(db, "agency_profiles"));
    expect(await count(db, "workspace_members", "status = 'pending'")).toBe(1);
    expect(await count(db, "workspace_members", "user_id = $1 and status = 'inactive'", [ids.away])).toBe(1);
    expect(await count(db, "workspace_members", "user_id = $1 and role = 'customer' and client_record_id = 'test-client'", [ids.client])).toBe(1);
  });

  it("stays in step after add, role change, customer link, deactivate and remove, in the same transaction", async () => {
    await as(db, null);
    await db.query("insert into auth.users (email, email_confirmed_at) values ('later@example.test', now())");
    expect(await differences(db)).toEqual([]);
    const later = (await db.query("select id from auth.users where email = 'later@example.test'")).rows[0].id;
    await db.query("update public.agency_profiles set role = 'admin', status = 'active' where id = $1", [later]);
    expect(await count(db, "workspace_members", "user_id = $1 and role = 'admin' and status = 'active'", [later])).toBe(1);
    await db.query("update public.agency_profiles set role = 'customer', client_record_id = 'test-client', customer_owner = true where id = $1", [later]);
    expect(await differences(db)).toEqual([]);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.staff]);
    expect(await differences(db)).toEqual([]);
    await db.query("delete from public.agency_profiles where id = $1", [later]);
    expect(await count(db, "workspace_members", "user_id = $1", [later])).toBe(0);
    await db.query("delete from auth.users where id = $1", [ids.away]);
    expect(await differences(db)).toEqual([]);
    // A profile save that fails leaves the membership as it was.
    expect((await attempt(db, "update public.agency_profiles set role = 'customer' where id = $1", [ids.admin])).error).toMatch(/customer_link_check|must link to an existing Client/);
    expect(await differences(db)).toEqual([]);
    // As the app does it: an admin activating staff through the profile, signed in.
    await db.query("update public.agency_profiles set status = 'active' where id = $1", [ids.staff]);
    await as(db, ids.admin);
    const saved = await attempt(db, "update public.agency_profiles set role = 'admin' where id = $1", [ids.staff]);
    expect(saved.error).toBeUndefined();
    expect(await differences(db)).toEqual([]);
  });

  it("running the migration a second time is safe: same workspace, same members, the name kept", async () => {
    await as(db, null);
    await db.query("update public.workspaces set name = 'Renamed later' where id = $1", [WS1]);
    const before = (await db.query("select * from public.workspace_members order by user_id")).rows;
    await db.exec(sql(MIGRATION));
    expect((await db.query("select * from public.workspace_members order by user_id")).rows).toEqual(before);
    expect((await db.query("select name from public.workspaces")).rows).toEqual([{ name: "Renamed later" }]);
    expect(await differences(db)).toEqual([]);
    expect((await db.query("select count(*)::int as n from pg_trigger where tgname = 'agency_profiles_sync_workspace_one'")).rows[0].n).toBe(1);
  });
});

describe("step 2: helpers for two workspaces", () => {
  let db;
  let ids;
  const helpers = async (person, ws) => {
    await as(db, person);
    const { rows } = await db.query(`select ${HELPERS.map((name) => `public.${name}($1) as ${name}`).join(", ")}`, [ws]);
    return rows[0];
  };
  const only = (...trueOnes) => Object.fromEntries(HELPERS.map((name) => [name, trueOnes.includes(name)]));
  const none = only();
  const staffOf = only("is_workspace_member", "is_workspace_staff");
  const adminOf = only("is_workspace_member", "is_workspace_staff", "is_workspace_admin");
  const customerOf = only("is_workspace_member", "is_workspace_customer");

  beforeAll(async () => {
    db = await migratedDatabase();
    // Workspace 1 (A) from profiles. B's people signed up (pending in A) and are members of B only.
    ids = await addPeople(db, {
      aAdmin: { role: "admin" }, aStaff: { role: "user", manager: "aAdmin" }, aCustomer: { role: "customer" },
      freelancer: { role: "user", manager: "aAdmin" }, bothCustomer: { role: "customer" },
    });
    await as(db, null);
    for (const key of ["bAdmin", "bStaff", "bCustomer", "nobody"]) {
      ids[key] = (await db.query("insert into auth.users (email, email_confirmed_at) values ($1, now()) returning id", [`${key}@example.test`])).rows[0].id;
    }
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active')", [WS2]);
    await db.query(`insert into public.workspace_members (workspace_id, user_id, role, status, client_record_id) values
      ($1, $2, 'admin', 'active', null), ($1, $3, 'user', 'active', null), ($1, $4, 'customer', 'active', 'b-client'),
      ($1, $5, 'user', 'active', null), ($1, $6, 'customer', 'active', 'b-client-2')`,
    [WS2, ids.bAdmin, ids.bStaff, ids.bCustomer, ids.freelancer, ids.bothCustomer]);
    // A login with no membership at all.
    await db.query("delete from public.workspace_members where user_id = $1", [ids.nobody]);
  }, SLOW);

  it("every helper gives the right answer for each person in each workspace", async () => {
    const expected = {
      aAdmin: [adminOf, none], aStaff: [staffOf, none], aCustomer: [customerOf, none],
      bAdmin: [none, adminOf], bStaff: [none, staffOf], bCustomer: [none, customerOf],
      freelancer: [staffOf, staffOf], bothCustomer: [customerOf, customerOf], nobody: [none, none],
    };
    for (const [person, [inA, inB]] of Object.entries(expected)) {
      expect(await helpers(ids[person], WS1), `${person} in A`).toEqual(inA);
      expect(await helpers(ids[person], WS2), `${person} in B`).toEqual(inB);
      expect(await helpers(ids[person], "00000000-0000-0000-0000-00000000ffff"), `${person} in a made-up workspace`).toEqual(none);
    }
  });

  it("pending and inactive memberships give false; B's people are pending in A because they signed up", async () => {
    expect(await helpers(ids.bAdmin, WS1)).toEqual(none);
    await as(db, null);
    await db.query("update public.workspace_members set status = 'inactive' where workspace_id = $1 and user_id = $2", [WS2, ids.freelancer]);
    expect(await helpers(ids.freelancer, WS2)).toEqual(none);
    expect(await helpers(ids.freelancer, WS1)).toEqual(staffOf);
    await as(db, null);
    await db.query("update public.workspace_members set status = 'pending' where workspace_id = $1 and user_id = $2", [WS2, ids.freelancer]);
    expect(await helpers(ids.freelancer, WS2)).toEqual(none);
    await as(db, null);
    await db.query("update public.workspace_members set status = 'active' where workspace_id = $1 and user_id = $2", [WS2, ids.freelancer]);
  });

  it("workspace status: trial, active and read_only open it; pending_approval, suspended and closed do not", async () => {
    const open = { pending_approval: false, trial: true, active: true, read_only: true, suspended: false, closed: false };
    for (const [status, opens] of Object.entries(open)) {
      await as(db, null);
      await db.query("update public.workspaces set status = $2 where id = $1", [WS2, status]);
      expect(await helpers(ids.bAdmin, WS2), status).toEqual(opens ? adminOf : none);
      expect(await helpers(ids.bCustomer, WS2), status).toEqual(opens ? customerOf : none);
      // can_open is right for everyone; only B's active admin is told the status, even when it is closed.
      for (const [person, seesStatus] of [["bAdmin", true], ["freelancer", false], ["bCustomer", false], ["bStaff", false]]) {
        await as(db, ids[person]);
        const mine = (await db.query("select workspace_id, workspace_status, can_open from public.my_workspaces()")).rows;
        expect(mine.find((row) => row.workspace_id === WS2), `${person}, B ${status}`).toEqual({ workspace_id: WS2, workspace_status: seesStatus ? status : null, can_open: opens });
      }
      expect(await helpers(ids.freelancer, WS1), `A while B is ${status}`).toEqual(staffOf);
    }
    await as(db, null);
    await db.query("update public.workspaces set status = 'active' where id = $1", [WS2]);
  });

  it("workspace_manager_of: the person's manager in A only (records have no workspace until step 3)", async () => {
    const managerOf = async (caller, ws, person) => {
      await as(db, caller);
      return (await db.query("select public.workspace_manager_of($1, $2) as yes", [ws, person])).rows[0].yes;
    };
    expect(await managerOf(ids.aAdmin, WS1, ids.aStaff)).toBe(true);
    expect(await managerOf(ids.aAdmin, WS1, ids.freelancer)).toBe(true);
    expect(await managerOf(ids.aAdmin, WS2, ids.freelancer)).toBe(false);
    expect(await managerOf(ids.aStaff, WS1, ids.aAdmin)).toBe(false);
    expect(await managerOf(ids.bAdmin, WS2, ids.freelancer)).toBe(false);
    expect(await managerOf(ids.nobody, WS1, ids.aStaff)).toBe(false);
    // As today (is_agency_manager_of), still their manager after the person has left.
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.aStaff]);
    expect(await managerOf(ids.aAdmin, WS1, ids.aStaff)).toBe(true);
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'active' where id = $1", [ids.aStaff]);
    // Someone with no membership in the workspace is nobody's report there.
    expect(await managerOf(ids.aAdmin, WS1, ids.nobody)).toBe(false);
    // Not their manager any more once the manager's membership is inactive.
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.aAdmin]);
    expect(await managerOf(ids.aAdmin, WS1, ids.aStaff)).toBe(false);
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'active' where id = $1", [ids.aAdmin]);
  });

  it("my_workspaces lists only the person's own workspaces", async () => {
    const mine = async (person) => {
      await as(db, person);
      return (await db.query("select name, role, member_status, can_open from public.my_workspaces()")).rows;
    };
    const [a] = (await (async () => { await as(db, null); return (await db.query("select name from public.workspaces where id = $1", [WS1])).rows.map((row) => row.name); })());
    expect(await mine(ids.freelancer)).toEqual(expect.arrayContaining([{ name: "Agency B", role: "user", member_status: "active", can_open: true }, { name: a, role: "user", member_status: "active", can_open: true }]));
    expect(await mine(ids.freelancer)).toHaveLength(2);
    expect(await mine(ids.bAdmin)).toEqual(expect.arrayContaining([{ name: "Agency B", role: "admin", member_status: "active", can_open: true }, { name: a, role: "user", member_status: "pending", can_open: false }]));
    expect(await mine(ids.aCustomer)).toEqual([{ name: a, role: "customer", member_status: "active", can_open: true }]);
    expect(await mine(ids.nobody)).toEqual([]);
  });

  it("signed in, people read only their own memberships and those workspaces; the platform tables not at all", async () => {
    await as(db, ids.freelancer);
    expect((await db.query("select user_id from public.workspace_members")).rows.every((row) => row.user_id === ids.freelancer)).toBe(true);
    expect((await db.query("select id from public.workspaces order by id")).rows.map((row) => row.id)).toEqual([WS1, WS2]);
    await as(db, ids.aAdmin);
    expect((await db.query("select count(*)::int as n from public.workspace_members")).rows[0].n).toBe(1);
    expect((await db.query("select id from public.workspaces")).rows.map((row) => row.id)).toEqual([WS1]);
    for (const table of ["platform_owners", "platform_audit"]) expect((await attempt(db, `select * from public.${table}`)).error, table).toMatch(/permission denied/);
    await as(db, ids.nobody);
    expect((await db.query("select count(*)::int as n from public.workspaces")).rows[0].n).toBe(0);
    expect((await db.query("select count(*)::int as n from public.workspace_members")).rows[0].n).toBe(0);
  });

  it("only id, name and slug of a workspace can be read: no plan, trial end or status for staff, customers, admins or inactive members", async () => {
    await as(db, null);
    await db.query("update public.workspaces set plan = 'pro', trial_ends_at = now() + interval '9 days' where id = $1", [WS2]);
    await db.query("update public.workspace_members set status = 'inactive' where workspace_id = $1 and user_id = $2", [WS2, ids.bStaff]);
    for (const person of ["bCustomer", "bStaff", "freelancer", "bothCustomer", "bAdmin", "aCustomer"]) {
      await as(db, ids[person]);
      for (const column of ["plan", "trial_ends_at", "status", "time_zone", "default_currency", "*"]) {
        expect((await attempt(db, `select ${column} from public.workspaces`)).error, `${person}: ${column}`).toMatch(/permission denied/);
      }
      expect((await attempt(db, "select id, name, slug from public.workspaces")).error, person).toBeUndefined();
    }
    // The inactive member still sees the workspace's name (their own membership row), nothing else.
    await as(db, ids.bStaff);
    expect((await db.query("select workspace_status, member_status, can_open from public.my_workspaces() where workspace_id = $1", [WS2])).rows)
      .toEqual([{ workspace_status: null, member_status: "inactive", can_open: false }]);
    // An inactive admin is not told the status either.
    await as(db, null);
    await db.query("update public.workspace_members set status = 'inactive' where workspace_id = $1 and user_id = $2", [WS2, ids.bAdmin]);
    await as(db, ids.bAdmin);
    expect((await db.query("select workspace_status from public.my_workspaces() where workspace_id = $1", [WS2])).rows).toEqual([{ workspace_status: null }]);
    await as(db, null);
    await db.query("update public.workspace_members set status = 'active' where workspace_id = $1 and user_id = any($2)", [WS2, [ids.bAdmin, ids.bStaff]]);
    await as(db, ids.bAdmin);
    expect((await db.query("select workspace_status from public.my_workspaces() where workspace_id = $1", [WS2])).rows).toEqual([{ workspace_status: "active" }]);
    expect((await db.query("select workspace_status from public.my_workspaces() where workspace_id = $1", [WS1])).rows).toEqual([{ workspace_status: null }]);
  });

  it("a second run of the migration removes an earlier whole-table grant on workspaces", async () => {
    await as(db, null);
    await db.exec("grant select on public.workspaces to authenticated");
    await db.exec(sql(MIGRATION));
    const { rows } = await db.query(`select column_name from information_schema.columns c
      where table_schema = 'public' and table_name = 'workspaces' and has_column_privilege('authenticated', 'public.workspaces', c.column_name, 'SELECT')
      order by column_name`);
    expect(rows.map((row) => row.column_name)).toEqual(["id", "name", "slug"]);
    expect((await db.query("select has_table_privilege('authenticated', 'public.workspaces', 'SELECT') as whole")).rows[0].whole).toBe(false);
  });

  it("a signed-out visitor gets nothing: no table, no helper", async () => {
    await as(db, null);
    await db.exec("set role anon");
    for (const table of TABLES) expect((await attempt(db, `select * from public.${table}`)).error, table).toMatch(/permission denied/);
    for (const name of HELPERS) expect((await attempt(db, `select public.${name}($1)`, [WS1])).error, name).toMatch(/permission denied/);
    expect((await attempt(db, "select * from public.my_workspaces()")).error).toMatch(/permission denied/);
    expect((await attempt(db, "select public.workspace_manager_of($1, $1)", [WS1])).error).toMatch(/permission denied/);
    await db.exec("reset role");
  });

  it("nobody can write to the four tables from the browser: staff, customers, and admins too", async () => {
    const writes = {
      workspaces: [`insert into public.workspaces (name, slug, status) values ('Mine', 'mine', 'active')`, `update public.workspaces set status = 'active'`, `delete from public.workspaces`],
      workspace_members: [`insert into public.workspace_members (workspace_id, user_id, role, status) values ('${WS2}', auth.uid(), 'admin', 'active')`, `update public.workspace_members set role = 'admin'`, `delete from public.workspace_members`],
      platform_owners: ["insert into public.platform_owners (user_id) values (auth.uid())", "update public.platform_owners set note = 'x'", "delete from public.platform_owners"],
      platform_audit: ["insert into public.platform_audit (action) values ('x')", "update public.platform_audit set action = 'x'", "delete from public.platform_audit"],
    };
    const before = await Promise.all(TABLES.map((table) => count(db, table)));
    for (const person of ["aStaff", "aCustomer", "bCustomer", "freelancer", "aAdmin", "bAdmin", "nobody"]) {
      for (const [table, statements] of Object.entries(writes)) {
        for (const statement of statements) {
          await as(db, ids[person]);
          expect((await attempt(db, statement)).error, `${person}: ${statement}`).toMatch(/permission denied/);
        }
      }
    }
    for (const name of ["sync_workspace_one_member", "sync_workspace_one_members", "workspace_role"]) {
      await as(db, ids.aAdmin);
      const call = name === "sync_workspace_one_members" ? `select public.${name}()` : `select public.${name}('${WS1}')`;
      expect((await attempt(db, call)).error, name).toMatch(/permission denied/);
    }
    expect(await Promise.all(TABLES.map((table) => count(db, table)))).toEqual(before);
  });
});

describe("backup and restore with workspaces", () => {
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
    ids = await addPeople(db, { admin: { role: "admin" }, staff: { role: "user" }, customer: { role: "customer" } });
    await as(db, null);
    await db.exec("create schema test_copy; create table test_copy.marker (label text); insert into test_copy.marker values ('agency-os-test');");
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'trial')", [WS2]);
    await db.query("insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'admin', 'active')", [WS2, ids.staff]);
  }, SLOW);

  it("backs up workspaces and members, leaves the platform tables out, and restores them in order", async () => {
    const built = await makeRecordsBackup({ rpc: rpcAs(ids.admin), createdBy: { id: ids.admin } });
    const backup = readBackup(built.bytes);
    const names = backup.tables.map((table) => table.name);
    expect(names).toEqual(expect.arrayContaining(["workspaces", "workspace_members"]));
    expect(names).not.toContain("platform_owners");
    expect(names).not.toContain("platform_audit");
    const sqlText = buildRestoreSql(backup);
    const at = (text) => sqlText.indexOf(`-- ${text}:`);
    expect(at("agency_profiles")).toBeLessThan(at("workspaces"));
    expect(at("workspaces")).toBeLessThan(at("workspace_members"));
    expect(at("workspace_members")).toBeLessThan(at("agency_records"));

    // Clear everything a backup holds, then restore.
    await as(db, null);
    await db.exec(`set session_replication_role = replica; ${names.map((name) => `delete from public.${name};`).join(" ")} set session_replication_role = origin;`);
    expect(await count(db, "workspaces")).toBe(0);
    expect(await restore(backup)).toBe("");
    expect(await count(db, "workspaces")).toBe(2);
    expect(await count(db, "workspace_members", "workspace_id = $1", [WS2])).toBe(1);
    expect(await differences(db)).toEqual([]);
    // The sync trigger is back on after the restore.
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids.customer]);
    expect(await differences(db)).toEqual([]);
    await db.query("update public.agency_profiles set status = 'active' where id = $1", [ids.customer]);
  }, SLOW);

  it("a backup made before workspaces existed still restores, and workspace 1's members follow the people", async () => {
    const built = await makeRecordsBackup({ rpc: rpcAs(ids.admin), createdBy: { id: ids.admin } });
    const backup = readBackup(built.bytes);
    const old = { ...backup, tables: backup.tables.filter((table) => !["workspaces", "workspace_members"].includes(table.name)) };
    old.tables = old.tables.map((table) => (table.name === "agency_profiles" ? { ...table, rows: table.rows.map((row) => (row.id === ids.staff ? { ...row, role: "admin" } : row)) } : table));
    expect(await restore(old)).toBe("");
    await as(db, null);
    expect((await db.query("select role from public.workspace_members where workspace_id = $1 and user_id = $2", [WS1, ids.staff])).rows[0].role).toBe("admin");
    expect(await differences(db)).toEqual([]);
    expect(await count(db, "workspace_members", "workspace_id = $1", [WS2])).toBe(1);
  }, SLOW);
});

describe("platform owners", () => {
  const manual = readFileSync(resolve(MIGRATIONS_DIR, "../manual/add-platform-owner.sql"), "utf8");

  it("the migration leaves platform_owners empty and names no email address", async () => {
    expect(sql(MIGRATION)).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(manual.replace(/^--.*$/gm, "")).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    const db = await migratedDatabase();
    expect(await count(db, "platform_owners")).toBe(0);
    expect(await count(db, "platform_audit")).toBe(0);
  }, SLOW);

  it("the manual file refuses until an email is typed, then adds that login once and logs it", async () => {
    const db = await migratedDatabase();
    await addPeople(db, { owner: { role: "admin" } });
    await as(db, null);
    await expect(db.exec(manual)).rejects.toThrow(/type your login email/);
    await expect(db.exec(manual.replace("'TYPE-YOUR-EMAIL-HERE';", "'nobody-here@example.test';"))).rejects.toThrow(/no login has that email/);
    const email = (await db.query("select email from auth.users limit 1")).rows[0].email;
    const filled = manual.replace("'TYPE-YOUR-EMAIL-HERE';", `'${email.toUpperCase()}';`);
    await db.exec(filled);
    await db.exec(filled);
    expect(await count(db, "platform_owners")).toBe(1);
    expect(await count(db, "platform_audit", "action = 'platform_owner_added'")).toBe(1);
  }, SLOW);
});
