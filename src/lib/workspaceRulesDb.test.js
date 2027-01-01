// Step 7 (20270128000000_workspace_rules.sql): every access rule checks the row's own
// workspace. The attack tests of docs/workspaces-plan.md section 5 that belong to this
// step (read, change, guess ids, no workspace, read-only workspace, platform owner), rule
// by rule, for every table and every command, plus: workspace 1 works exactly as before,
// the catalog check of 5.2, and the speed test of 5.4.
//
// The step 3 lock (browser saves only in workspace 1) stays in the migration. To show the
// rules work on their own, most tests switch it off inside a transaction that is rolled
// back; one test shows the lock still refuses.
import { describe, it, expect, beforeAll } from "vitest";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, addPeople, as, attempt, migratedDatabase } from "@/test/pgDatabase";
import { PEOPLE, addEveryKind, appSaves } from "@/test/workspaceScenario";
import { KINDS, MATRIX_FUNCTION, ROLE_CHECKS, accessOfEveryone, addData, bareCalls, everyRow, policies } from "@/test/accessMatrix";
import {
  LOCK_OFF, MEMBERS, NO_WORKSPACE_TABLES, PEOPLE_KEYS, WORKSPACES, WORKSPACE_MATRIX, WS1, WS_A, WS_B,
  addTwoAgencies, claimsFor, done, parseMatrix, recordsFor,
} from "@/test/twoAgencies";

const SLOW = 900000;
const RULES = "20270128000000_workspace_rules.sql";
const rulesSql = readFileSync(resolve(MIGRATIONS_DIR, RULES), "utf8");
const ALL_WS = [WS1, WS_A, WS_B];
const SAVES = ["change", "delete", "add"];
const isSave = (op) => SAVES.includes(op) || op.startsWith("add to ") || op.startsWith("move to ");

/** One person's matrix, with the lock switched off (or on) inside a rolled-back transaction. */
async function matrixOf(db, ids, key, { lock = "off", aal } = {}) {
  await as(db, null);
  await db.exec("begin");
  try {
    if (lock === "off") await db.exec(LOCK_OFF);
    const { rows } = await db.query("select x from public.test_workspace_matrix($1, $2) x", [JSON.stringify(claimsFor(ids, key, { aal })), ALL_WS]);
    return parseMatrix(rows.map((row) => row.x));
  } finally {
    await db.exec("rollback");
  }
}

const memberWorkspaces = (key) => Object.keys(MEMBERS[key]).map((label) => WORKSPACES[label]);
const keysSeen = (matrix, table, ws) => matrix.filter((e) => e.table === table && e.ws === ws && e.op === "seen" && e.result === "1").map((e) => e.key).sort();

describe("step 7: two agencies, rule by rule", () => {
  let db;
  let ids;
  const m = {};

  beforeAll(async () => {
    db = await migratedDatabase();
    ({ ids } = await addTwoAgencies(db));
    await as(db, null);
    await db.exec(WORKSPACE_MATRIX);
    for (const key of PEOPLE_KEYS) m[key] = await matrixOf(db, ids, key);
  }, SLOW);

  it("the test covers every table with access rules, in each workspace, and every try", () => {
    const tables = new Set(m.aAdmin.map((e) => e.table));
    const withRules = new Set(["agency_customer_invitations", "agency_email_activity", "agency_private_settings", "agency_profiles", "agency_records",
      "agency_remote_work_profiles", "agency_remote_work_settings", "agency_staff_availability", "auth_security_audit", "auth_security_settings",
      "backup_runs", "client_request_links", "notification_settings", "notifications", "staff_invitations", "task_stage_events",
      "user_account_profiles", "workspace_members", "workspaces"]);
    for (const table of withRules) expect(tables.has(table), table).toBe(true);
    // Every table with a workspace has rows in all three workspaces.
    for (const table of tables) {
      if (NO_WORKSPACE_TABLES[table] || table === "workspace_members") continue;
      for (const ws of ALL_WS) expect(m.aAdmin.some((e) => e.table === table && e.ws === ws), `${table} in ${ws}`).toBe(true);
    }
    const ops = new Set(m.aAdmin.map((e) => e.op));
    for (const op of ["seen", "change", "delete", "add", `add to ${WS_B}`, `move to ${WS_B}`]) expect(ops.has(op), op).toBe(true);
  });

  it("nobody sees, changes, deletes or adds anything in a workspace they are not a member of", () => {
    for (const key of PEOPLE_KEYS) {
      const mine = new Set(memberWorkspaces(key));
      // Every sign-up also has a pending membership of workspace 1: it opens nothing but the
      // person's own notifications and their settings, as before step 7.
      const ownRows = new Set([...mine, WS1]);
      const leaks = m[key].filter((e) => {
        const target = e.op.match(/^(?:add to|move to) (.+)$/)?.[1];
        if (["notifications", "notification_settings"].includes(e.table) && e.key === ids[key] && ownRows.has(e.ws) && (!target || (e.op.startsWith("add to ") && ownRows.has(target)))) return false;
        // Adding into, or moving to, a workspace they are not in.
        if (target) return !mine.has(target) && done(e);
        // Their own membership rows are theirs in every workspace (read only).
        if (e.table === "workspace_members" && e.key === ids[key] && e.op === "seen") return false;
        return e.ws !== "-" && e.table !== "workspaces" && !mine.has(e.ws) && (e.op === "seen" ? e.result === "1" : done(e));
      });
      expect(leaks.map((e) => e.line), key).toEqual([]);
    }
  });

  it("a saved row never moves to another workspace, whoever tries", () => {
    for (const key of PEOPLE_KEYS) expect(m[key].filter((e) => e.op.startsWith("move to ") && done(e)).map((e) => e.line), key).toEqual([]);
  });

  it("same record ids in workspace 1, A and B: each admin sees only their own workspace's", () => {
    for (const [key, ws] of [["aAdmin", WS_A], ["bAdmin", WS_B]]) {
      const seen = m[key].filter((e) => e.table === "agency_records" && e.op === "seen" && e.result === "1");
      expect(new Set(seen.map((e) => e.ws))).toEqual(new Set([ws]));
      expect(seen.map((e) => e.key).sort()).toEqual(recordsFor({}).map(([entity, id]) => `${entity}/${id}`).sort());
    }
  });

  it("an admin sees every row of their own workspace in every table an admin may read", () => {
    const adminReads = ["agency_customer_invitations", "agency_email_activity", "agency_private_settings", "agency_records", "agency_remote_work_profiles",
      "agency_remote_work_settings", "agency_staff_availability", "auth_security_audit", "client_request_links", "staff_invitations", "task_stage_events"];
    for (const [key, ws] of [["aAdmin", WS_A], ["bAdmin", WS_B], ["freelancer", WS_B], ["ownerAdmin", WS_A]]) {
      for (const table of adminReads) {
        const rows = m[key].filter((e) => e.table === table && e.ws === ws && e.op === "seen");
        expect(rows.length, `${key} ${table}`).toBeGreaterThan(0);
        expect(rows.filter((e) => e.result !== "1").map((e) => e.line), `${key} ${table}`).toEqual([]);
      }
      // ... and may save there.
      for (const op of ["change", "delete", "add"]) {
        expect(m[key].some((e) => e.table === "agency_records" && e.ws === ws && e.op === op && done(e)), `${key} ${op}`).toBe(true);
      }
    }
  });

  it("a role in one workspace never counts in another: the freelancer is staff in A and admin in B", () => {
    // Tries inside the row's own workspace (adding into another one is the other workspace's question).
    const except = (matrix, ws) => matrix.filter((e) => e.ws === ws && !["notifications", "workspace_members"].includes(e.table) && !/^(add|move) to /.test(e.op)).map((e) => `${e.table}|${e.key}|${e.op}|${e.result}`).sort();
    // In A, exactly what another staff member with nothing assigned may do; in B, exactly what B's admin may do.
    expect(except(m.freelancer, WS_A)).toEqual(except(m.aStaff2, WS_A));
    expect(except(m.freelancer, WS_B)).toEqual(except(m.bAdmin, WS_B));
    // The platform owner who is also A's admin: exactly A's admin, and nothing more.
    expect(except(m.ownerAdmin, WS_A)).toEqual(except(m.aAdmin, WS_A));
    expect(keysSeen(m.freelancer, "agency_records", WS_A)).not.toContain("Invoice/inv1");
    expect(keysSeen(m.freelancer, "agency_records", WS_B)).toContain("Invoice/inv1");
  });

  it("staff see their own rows and the shared kinds; record-id helpers work in workspace 1 only until step 8", () => {
    const own = keysSeen(m.aStaff, "agency_records", WS_A);
    for (const key of ["Task/t1", "TimeLog/tl1", "Payslip/ps1", "IncentiveTarget/it1", "Lead/l1", "LeadValue/lv1", "Note/n1", "PortalService/svc1"]) expect(own, key).toContain(key);
    for (const key of ["Task/t2", "Invoice/inv1", "Expense/e1", "Client/c-1", "Project/p1", "LeadActivity/la1", "User/u-staff"]) expect(own, key).not.toContain(key);
    // The same staff member in workspace 1's copy of the data sees more (assigned project, lead activity) — but only in workspace 1.
    expect(keysSeen(m.aStaff2, "agency_records", WS_A)).not.toContain("Task/t1");
  });

  it("customers: the client comes from the membership of that same workspace", () => {
    const portal = (client) => (client === "c-1"
      ? ["ClientPortalProfile/cpp1", "ClientProfileChangeRequest/cr1", "JobRequest/jr1", "PortalService/svc1"]
      : ["ClientPortalProfile/cpp2", "JobRequest/jr2", "PortalService/svc1", "RequestComment/rc1"]).sort();
    expect(keysSeen(m.aCustomer, "agency_records", WS_A)).toEqual(portal("c-1"));
    expect(keysSeen(m.bCustomer, "agency_records", WS_B)).toEqual(portal("c-1"));
    expect(keysSeen(m.bothCustomer, "agency_records", WS_A)).toEqual(portal("c-1"));
    expect(keysSeen(m.bothCustomer, "agency_records", WS_B)).toEqual(portal("c-2"));
    // Invitations of a client: its owner in that workspace only.
    expect(keysSeen(m.aCustomer, "agency_customer_invitations", WS_A)).toEqual(["buyer@example.test"]);
    expect(keysSeen(m.bCustomer, "agency_customer_invitations", WS_B)).toEqual(["buyer@example.test"]);
    expect(keysSeen(m.bothCustomer, "agency_customer_invitations", WS_A)).toEqual([]);
    expect(keysSeen(m.bothCustomer, "agency_customer_invitations", WS_B)).toEqual([]);
    // A customer may add a draft request for their own client only.
    const adds = (key, ws) => m[key].filter((e) => e.table === "agency_records" && e.ws === ws && e.op === "add" && done(e)).map((e) => e.key).sort();
    expect(adds("bothCustomer", WS_A)).toEqual(["ClientProfileChangeRequest/cr1", "JobRequest/jr1"]);
    expect(adds("bothCustomer", WS_B)).toEqual(["JobRequest/jr2"]);
  });

  it("people: an admin reads only people of a workspace where they are admin; nobody here changes roles", () => {
    const emailOf = Object.fromEntries(PEOPLE_KEYS.map((key) => [ids[key], `${key.toLowerCase()}@example.test`]));
    const peopleOf = (label) => PEOPLE_KEYS.filter((key) => MEMBERS[key][label]).map((key) => `${key.toLowerCase()}@example.test`);
    for (const key of PEOPLE_KEYS) {
      const adminIn = Object.entries(MEMBERS[key]).filter(([, [role]]) => role === "admin").map(([label]) => label);
      const expected = [...new Set([`${key.toLowerCase()}@example.test`, ...adminIn.flatMap(peopleOf)])].sort();
      expect(keysSeen(m[key], "agency_profiles", "-"), key).toEqual(expected);
      const accounts = keysSeen(m[key], "user_account_profiles", "-").map((id) => emailOf[id]).sort();
      const selfIfMember = Object.keys(MEMBERS[key]).length ? [`${key.toLowerCase()}@example.test`] : [];
      expect(accounts, key).toEqual([...new Set([...selfIfMember, ...adminIn.flatMap(peopleOf)])].sort());
      // Roles are changed by workspace 1's admins only, until a later step.
      expect(m[key].filter((e) => e.table === "agency_profiles" && isSave(e.op) && done(e)).map((e) => e.line), key).toEqual([]);
      // Sign-in settings and the backup history: workspace 1's admins only.
      for (const table of ["auth_security_settings", "backup_runs"]) expect(m[key].filter((e) => e.table === table && done(e)).map((e) => e.line), key).toEqual([]);
      // Own memberships only.
      expect(m[key].filter((e) => e.table === "workspace_members" && e.op === "seen" && e.result === "1").every((e) => e.key === ids[key]), key).toBe(true);
    }
  });

  it("own rows: notifications and their settings in my workspaces only", () => {
    for (const key of PEOPLE_KEYS) {
      const seen = m[key].filter((e) => e.table === "notifications" && e.op === "seen" && e.result === "1");
      expect(seen.every((e) => e.key === ids[key]), key).toBe(true);
      // Their workspaces, and workspace 1, where every sign-up has a pending membership.
      expect(seen.every((e) => [...memberWorkspaces(key), WS1].includes(e.ws)), key).toBe(true);
    }
    for (const key of ["freelancer", "bothCustomer"]) {
      expect(m[key].filter((e) => e.table === "notifications" && e.op === "seen" && e.result === "1").map((e) => e.ws).sort(), key).toEqual([WS1, WS_A, WS_B].sort());
    }
    // Someone with no membership row at all in a workspace never sees their rows there.
    expect(m.bAdmin.filter((e) => e.table === "notifications" && e.ws === WS_A && e.result === "1")).toEqual([]);
    expect(m.freelancer.filter((e) => e.table === "notifications" && e.op === "change" && done(e)).map((e) => e.ws).sort()).toEqual([WS1, WS_A, WS_B].sort());
  });

  it("no workspace, and the platform owner: nothing of any business row", () => {
    for (const key of ["nobody", "platformOwner"]) {
      const got = m[key].filter((e) => (e.op === "seen" ? e.result === "1" : done(e)));
      // Only their own identity row, and their own (pending) membership of workspace 1.
      expect(got.map((e) => `${e.table}|${e.op}`), key).toEqual(["agency_profiles|seen", "workspace_members|seen"]);
    }
  });

  it("a read-only workspace: reading as before, every save refused; a suspended one: nothing", async () => {
    await as(db, null);
    await db.query("update public.workspaces set status = 'read_only' where id = $1", [WS_B]);
    const readOnly = await matrixOf(db, ids, "bAdmin");
    const freelancer = await matrixOf(db, ids, "freelancer");
    await db.query("update public.workspaces set status = 'suspended' where id = $1", [WS_A]);
    const suspended = await matrixOf(db, ids, "aAdmin");
    await db.query("update public.workspaces set status = 'active' where id = any($1)", [[WS_A, WS_B]]);

    const seen = (matrix, ws) => matrix.filter((e) => e.ws === ws && e.op === "seen").map((e) => e.line).sort();
    expect(seen(readOnly, WS_B)).toEqual(seen(m.bAdmin, WS_B));
    for (const matrix of [readOnly, freelancer]) {
      expect(matrix.filter((e) => e.ws === WS_B && isSave(e.op) && done(e)).map((e) => e.line)).toEqual([]);
      expect(matrix.filter((e) => e.op === `add to ${WS_B}` && done(e)).map((e) => e.line)).toEqual([]);
    }
    // The freelancer's other workspace is not affected.
    expect(freelancer.some((e) => e.ws === WS_A && e.op === "add" && done(e))).toBe(true);
    // (Their own membership row stays readable, so the picker can show why.)
    expect(suspended.filter((e) => e.ws === WS_A && e.table !== "workspace_members" && (e.op === "seen" ? e.result === "1" : done(e))).map((e) => e.line)).toEqual([]);
  }, SLOW);

  it("the step 3 lock still refuses every browser save outside workspace 1", async () => {
    for (const key of ["bAdmin", "freelancer", "aCustomer"]) {
      const locked = await matrixOf(db, ids, key, { lock: "on" });
      expect(locked.filter((e) => e.ws !== "-" && e.ws !== WS1 && e.table !== "workspaces" && isSave(e.op) && done(e)).map((e) => e.line), key).toEqual([]);
      expect(locked.filter((e) => e.op.startsWith("add to ") && done(e)).map((e) => e.line), key).toEqual([]);
      // Reading is the rules' answer, lock or not.
      const seen = (matrix) => matrix.filter((e) => e.op === "seen").map((e) => e.line);
      expect(seen(locked), key).toEqual(seen(m[key]));
    }
  }, SLOW);

  it("storage: a member of workspace B only gets nothing from storage today", async () => {
    await as(db, null);
    await db.query(`insert into storage.buckets (id, name) values ('agency-assets', 'agency-assets'), ('agency-branding', 'agency-branding'),
      ('agency-customer-files', 'agency-customer-files'), ('agency-files', 'agency-files') on conflict do nothing`);
    for (const bucket of ["agency-assets", "agency-branding", "agency-customer-files", "agency-files"]) {
      await db.query("insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)", [bucket, `${ids.bAdmin}/jr1/${ids.bAdmin}/file.png`, ids.bAdmin]);
      await db.query("insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)", [bucket, `account/${ids.bStaff}/${ids.bStaff}/photo.png`, ids.bStaff]);
    }
    for (const key of ["bAdmin", "bStaff", "bCustomer"]) {
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claimsFor(ids, key))]);
      await db.exec("set role authenticated");
      expect((await db.query("select count(*)::int as n from storage.objects")).rows[0].n, key).toBe(0);
      for (const bucket of ["agency-assets", "agency-branding", "agency-customer-files", "agency-files"]) {
        const add = await attempt(db, "insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)", [bucket, `${ids[key]}/x/${ids[key]}/new.png`, ids[key]]);
        expect(add.code, `${key} ${bucket}`).toBe("42501");
        const del = await attempt(db, "delete from storage.objects where bucket_id = $1", [bucket]);
        expect(del.affected ?? 0, `${key} ${bucket}`).toBe(0);
      }
      await as(db, null);
    }
  });
});

describe("step 7: workspace 1 works exactly as before", () => {
  let db;
  let ids;
  let before;
  let rowsBefore;

  beforeAll(async () => {
    db = await migratedDatabase({ until: RULES });
    ids = await addEveryKind(db);
    await addData(db, ids);
    await as(db, null);
    await db.exec(MATRIX_FUNCTION);
    rowsBefore = await everyRow(db);
    before = await accessOfEveryone(db, ids);
    await as(db, null);
    await db.exec(rulesSql);
  }, SLOW);

  it("every kind of person sees, changes, deletes and adds exactly the same rows in every table", async () => {
    const after = await accessOfEveryone(db, ids);
    // The one change, on purpose: an admin reads only people of their own workspace, so no
    // longer the account profile of someone removed from agency_profiles (no membership left).
    const expected = structuredClone(before);
    expected.admin = expected.admin.map((line) => (line.startsWith("public.user_account_profiles seen:")
      ? line.split("\n").filter((row) => !row.includes(ids.noProfile)).join("\n").replace("seen: \n", "seen: ")
      : line));
    expect(expected.admin).not.toEqual(before.admin);
    for (const kind of KINDS) expect(after[kind], kind).toEqual(expected[kind]);
  }, SLOW);

  it("no row changed", async () => {
    expect(await everyRow(db)).toEqual(rowsBefore);
  }, SLOW);

  it("the saves of app version d2031e2 give the same results", async () => {
    const a = await migratedDatabase({ until: RULES });
    const b = await migratedDatabase();
    expect(await appSaves(b, await addPeople(b, PEOPLE))).toEqual(await appSaves(a, await addPeople(a, PEOPLE)));
  }, SLOW);

  it("workspace 1 made read-only: everything still reads, nothing saves, also through the database functions", async () => {
    const one = await migratedDatabase();
    const people = await addPeople(one, PEOPLE);
    await as(one, null);
    await one.exec("begin; select set_config('agency.workspace_one_status', 'read_only', true); update public.workspaces set status = 'read_only' where id = '00000000-0000-0000-0000-000000000001'; commit;");
    const lines = Object.fromEntries(await appSaves(one, people));
    for (const step of ["project", "task", "invoice", "next invoice number", "start timer", "new request link", "notification settings", "availability", "bank details"]) {
      expect(lines[step].error, step).toMatch(/read-only|row-level security|permission denied/);
    }
    await as(one, people.admin);
    expect((await one.query("select count(*)::int as n from public.agency_records")).rows[0].n).toBeGreaterThan(0);
  }, SLOW);
});

describe("step 7: the migration itself", () => {
  it("is safe to run twice, and the undo puts back every rule and the guard", async () => {
    const db = await migratedDatabase({ until: RULES });
    await as(db, null);
    const old = await policies(db);
    const guard = async () => (await db.query("select pg_get_functiondef('public.workspace_row_guard()'::regprocedure) as d")).rows[0].d;
    const oldGuard = await guard();
    await db.exec(rulesSql);
    const applied = await policies(db);
    const newGuard = await guard();
    expect(applied).not.toEqual(old);
    await db.exec(rulesSql);
    expect(await policies(db)).toEqual(applied);
    expect(await guard()).toBe(newGuard);
    await db.exec(`begin; select set_config('agency.workspace_rules_undo', 'on', true); ${rulesSql}; commit;`);
    expect(await policies(db)).toEqual(old);
    expect(await guard()).toBe(oldGuard);
  }, SLOW);

  it("stopped part way, or a rule not as expected, or an unknown rule: changes nothing", async () => {
    const db = await migratedDatabase({ until: RULES });
    await as(db, null);
    const before = await policies(db);
    await db.exec(`create sequence public.test_stop_count;
      create function public.test_stop_here() returns event_trigger language plpgsql as $$
      begin if nextval('public.test_stop_count') = 30 then raise exception 'Stopped part way (test)'; end if; end $$;
      create event trigger test_stop_here on ddl_command_end when tag in ('ALTER POLICY') execute function public.test_stop_here();`);
    const run = async () => { try { await db.exec(rulesSql); return {}; } catch (error) { return { error: error.message }; } };
    expect((await run()).error).toMatch(/Stopped part way/);
    await db.exec("drop event trigger test_stop_here; drop function public.test_stop_here(); drop sequence public.test_stop_count;");
    expect(await policies(db)).toEqual(before);

    await db.exec("alter policy notifications_read_own on public.notifications using (recipient_id = (select auth.uid()) or (select is_agency_admin()))");
    const changed = await policies(db);
    expect((await run()).error).toMatch(/Nothing was changed\. The access rule notifications_read_own on public\.notifications is not what this migration expects/);
    expect(await policies(db)).toEqual(changed);
    await db.exec("alter policy notifications_read_own on public.notifications using (recipient_id = (select auth.uid()))");

    await db.exec("create policy extra_read on public.notifications for select to authenticated using (true)");
    const extra = await policies(db);
    expect((await run()).error).toMatch(/Nothing was changed\. These access rules are not in this migration's list: notifications extra_read/);
    expect(await policies(db)).toEqual(extra);
  }, SLOW);

  it("waits at most 5 seconds for a lock, writes every rule out in full, and changes them in one statement", () => {
    expect(rulesSql).toMatch(/set_config\('lock_timeout', '5s', true\)/);
    expect((rulesSql.match(/^ {4}\('public\./gm) || []).length).toBe(38);
    expect(rulesSql).not.toMatch(/regexp_replace|replace\(/i);
    const code = rulesSql.replace(/--.*$/gm, "");
    expect((code.match(/\balter policy\b/gi) || []).length).toBeGreaterThan(0);
    expect(code.slice(code.indexOf("do $rules$"))).toMatch(/^do \$rules\$[\s\S]*\$rules\$;\s*$/);
  });
});

describe("5.2: nothing new without a workspace test (read from the database's catalog)", () => {
  // Every access rule in public, and the test above that covers it. A new table or rule
  // must be added here, with a workspace test, or this fails.
  const COVERED = {
    agency_customer_invitations: ["agency_customer_invitations_admin_read", "agency_customer_invitations_owner_read"],
    agency_email_activity: ["agency_email_activity_admin_read"],
    agency_private_settings: ["agency_private_settings_admin_insert", "agency_private_settings_admin_read", "agency_private_settings_admin_update"],
    agency_profiles: ["agency_profiles_admin_update", "agency_profiles_read_self_or_admin"],
    agency_records: ["agency_records_admin_delete", "agency_records_customer_insert", "agency_records_customer_read", "agency_records_customer_update",
      "agency_records_insert_member", "agency_records_read_active_members", "agency_records_staff_delete_own_post_media", "agency_records_update_member"],
    agency_remote_work_profiles: ["agency_remote_work_profiles_read_self_or_admin", "agency_remote_work_profiles_update_self"],
    agency_remote_work_settings: ["agency_remote_work_settings_admin_update", "agency_remote_work_settings_read_member"],
    agency_staff_availability: ["agency_staff_availability_read_authorized", "agency_staff_availability_update_self_or_admin"],
    auth_security_audit: ["auth_security_audit_admin_read", "auth_security_audit_read_own"],
    auth_security_settings: ["auth_security_settings_admin_read"],
    backup_runs: ["backup_runs_admin_read"],
    client_request_links: ["client_request_links_admin_read"],
    notification_settings: ["notification_settings_insert_own", "notification_settings_read_own", "notification_settings_update_own"],
    notifications: ["notifications_mark_own", "notifications_read_own"],
    staff_invitations: ["staff_invitations_admin_read"],
    task_stage_events: ["task_stage_events_read"],
    user_account_profiles: ["user_account_profiles_read_self_or_admin", "user_account_profiles_update_self"],
    workspace_members: ["workspace_members_read_own"],
    workspaces: ["workspaces_read_own"],
  };
  // Tables in public with no access rule at all: no browser access. Listed with the reason.
  const NO_RULES = {
    agency_email_settings: "read and written by Edge Functions and database functions only",
    agency_number_sequences: "written by the numbering functions only",
    request_link_sessions: "written by the request-link functions only",
    task_assignment_history: "written by a trigger only",
    platform_owners: NO_WORKSPACE_TABLES.platform_owners,
    platform_audit: NO_WORKSPACE_TABLES.platform_audit,
    stripe_webhook_events: NO_WORKSPACE_TABLES.stripe_webhook_events,
  };

  it("every table and access rule in the database is covered, and every rule checks the workspace once per query", async () => {
    const db = await migratedDatabase();
    await as(db, null);
    const tables = (await db.query("select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') order by 1")).rows.map((row) => row.relname);
    const rules = await policies(db);
    const byTable = {};
    for (const rule of rules.filter((r) => r.t.startsWith("public."))) (byTable[rule.t.slice(7)] ||= []).push(rule.policyname);
    for (const table of tables) {
      expect(Boolean(COVERED[table]) !== Boolean(NO_RULES[table]), `${table}: add it to COVERED (with a workspace test) or to NO_RULES (with a reason)`).toBe(true);
      expect((byTable[table] || []).sort(), table).toEqual((COVERED[table] || []).sort());
      // Every table with rules is in a workspace, or listed with its reason.
      const hasWorkspace = (await db.query("select 1 from pg_attribute where attrelid = $1::regclass and attname = 'workspace_id' and atttypid = 'uuid'::regtype", [`public.${table}`])).rows.length > 0;
      expect(hasWorkspace || Boolean(NO_WORKSPACE_TABLES[table]) || table === "workspace_members", `${table} has no workspace_id`).toBe(true);
    }
    for (const rule of rules.filter((r) => r.t.startsWith("public."))) {
      const text = `${rule.qual || ""} ${rule.with_check || ""}`;
      const table = rule.t.slice(7);
      // No no-argument function is called once per row.
      const bare = text.replace(/\( SELECT [a-z_.]+\([^()]*(\( SELECT [a-z_.]+\(\) AS [a-z_]+\))?[^()]*\) AS [a-z_]+\)/g, "0").match(/(?<![\w.])[a-z_.]+\(\)/g) || [];
      expect(bare.concat(bareCalls(rule.qual), bareCalls(rule.with_check)), rule.policyname).toEqual([]);
      // Every rule on a table with a workspace compares the row's workspace_id.
      if (!NO_WORKSPACE_TABLES[table] && table !== "workspace_members") expect(text, rule.policyname).toMatch(/workspace_id/);
      // No old workspace 1 role check is left in a rule.
      for (const old of ROLE_CHECKS.filter((name) => name !== "uid")) expect(text, rule.policyname).not.toMatch(new RegExp(`\\b${old}\\(`));
    }
  }, SLOW);
});

describe("5.4 speed: 20 agencies and 100,000 records", () => {
  const AGENCIES = 20;
  const PER_AGENCY = 5000;

  async function filled(agencies) {
    const db = await migratedDatabase();
    await as(db, null);
    const admin = (await db.query("insert into auth.users (email, email_confirmed_at) values ('speed-admin@example.test', now()) returning id")).rows[0].id;
    const staff = (await db.query("insert into auth.users (email, email_confirmed_at) values ('speed-staff@example.test', now()) returning id")).rows[0].id;
    // The same record ids in every agency: the old keys of step 5 go first (as in twoAgencies.js).
    for (const { t, conname } of (await db.query("select conrelid::regclass::text as t, conname from pg_constraint where connamespace = 'public'::regnamespace and conname like '%\\_old\\_key'")).rows) {
      await db.exec(`alter table ${t} drop constraint ${conname}`);
    }
    await db.exec("set session_replication_role = replica");
    for (let n = 1; n <= agencies; n += 1) {
      const ws = `00000000-0000-0000-0001-${String(n).padStart(12, "0")}`;
      await db.query("insert into public.workspaces (id, name, slug, status) values ($1, $2, $3, 'active')", [ws, `Agency ${n}`, `agency-${n}`]);
      // The mix of today's data: mostly time entries and tasks, then invoices and the rest.
      await db.query(`insert into public.agency_records (workspace_id, entity, record_id, payload)
        select $1, (array['TimeLog','TimeLog','TimeLog','Task','Task','Invoice','Note','Expense','Client','Project'])[1 + g % 10], 'r' || g,
          jsonb_build_object('user_id', $2::text, 'assigned_to', $2::text, 'status', 'todo', 'client_id', 'c' || (g % 50))
        from generate_series(1, ${PER_AGENCY}) g`, [ws, staff]);
    }
    const first = "00000000-0000-0000-0001-000000000001";
    await db.exec("set session_replication_role = origin");
    await db.query("insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'admin', 'active'), ($1, $3, 'user', 'active')", [first, admin, staff]);
    await db.exec("analyze");
    return { db, admin, staff, first };
  }

  const LISTS = {
    tasks: "select count(*) from public.agency_records where workspace_id = $1 and entity = 'Task'",
    invoices: "select count(*) from public.agency_records where workspace_id = $1 and entity = 'Invoice'",
    "time entries": "select count(*) from public.agency_records where workspace_id = $1 and entity = 'TimeLog'",
    dashboard: "select entity, count(*) from public.agency_records where workspace_id = $1 group by entity",
  };

  async function timeLists(setup) {
    const { db, admin, staff, first } = setup;
    const out = {};
    await as(db, null);
    await db.exec("set track_functions = 'all'");
    await db.exec("select pg_stat_reset()");
    for (const [who, person] of [["admin", admin], ["staff", staff]]) {
      await as(db, person);
      for (const [name, text] of Object.entries(LISTS)) {
        await db.query(text, [first]);
        const started = performance.now();
        for (let i = 0; i < 5; i += 1) await db.query(text, [first]);
        out[`${who} ${name}`] = (performance.now() - started) / 5;
      }
    }
    await as(db, null);
    await db.exec("select pg_stat_force_next_flush()");
    const calls = (await db.query("select funcname, calls::int from pg_stat_user_functions where funcname like 'my\\_%' or funcname like 'workspace\\_%'")).rows;
    return { out, calls: Object.fromEntries(calls.map((row) => [row.funcname, row.calls])) };
  }

  it("the main lists stay within 20% of one agency's, and the membership check runs once per query", async () => {
    const many = await filled(AGENCIES);
    const one = await filled(1);
    const total = (await many.db.query("select count(*)::int as n from public.agency_records")).rows[0].n;
    expect(total).toBeGreaterThanOrEqual(AGENCIES * PER_AGENCY);
    // The plan: the membership list is worked out once (an InitPlan), and the rows are found by the index that starts with workspace_id.
    await as(many.db, many.staff);
    const plan = (await many.db.query(`explain ${LISTS.tasks.replace("$1", `'${many.first}'`)}`)).rows.map((row) => Object.values(row)[0]).join("\n");
    expect(plan).toMatch(/InitPlan/);
    const a = await timeLists(many);
    const b = await timeLists(one);
    // Each list ran 6 times for 2 people; a check once per row would be 10,000s of calls.
    for (const [name, calls] of Object.entries(a.calls)) expect(calls, name).toBeLessThan(500);
    for (const name of Object.keys(LISTS)) {
      for (const who of ["admin", "staff"]) {
        const key = `${who} ${name}`;
        // Within 20%, with 5 ms allowed for timer noise on small numbers.
        expect(a.out[key], `${key}: ${a.out[key].toFixed(1)} ms with ${AGENCIES} agencies, ${b.out[key].toFixed(1)} ms with one`).toBeLessThanOrEqual(b.out[key] * 1.2 + 5);
      }
    }
    const report = `WORKSPACE SPEED ${total} records in ${AGENCIES} agencies: ${JSON.stringify(Object.fromEntries(Object.entries(a.out).map(([k, v]) => [k, +v.toFixed(1)])))}; one agency: ${JSON.stringify(Object.fromEntries(Object.entries(b.out).map(([k, v]) => [k, +v.toFixed(1)])))}; calls ${JSON.stringify(a.calls)}`;
    if (process.env.SPEED_LOG) appendFileSync(process.env.SPEED_LOG, `${report}\n`);
  }, SLOW);
});
