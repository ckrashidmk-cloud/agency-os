// Workspaces, steps 3 and 4 (20270122000000_workspace_columns.sql and
// 20270123000000_workspace_unique_rules.sql), on a real Postgres:
//   * every row of every changed table ends up in workspace 1, unchanged (counts and
//     content, updated_at included), with no notification, history row or number made;
//   * the same saves, made the way the live app (9db3312) makes them, give the same
//     results before and after both migrations: numbers, timers, request links,
//     invitations, one task per request, recurring expenses, notifications;
//   * numbers and "only one of these" rules count per workspace; the timer stays one per
//     person across all workspaces (D3);
//   * a browser user cannot add a row to, or move a row to, another workspace, in any
//     table, directly or through a database function;
//   * the workspace name follows Settings; the slug never changes;
//   * both migrations can run twice, and one that stops part way leaves nothing behind;
//   * backups carry workspace_id, and a backup made before this step restores into
//     workspace 1.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, addPeople, as, attempt, migratedDatabase, supabaseDatabase } from "@/test/pgDatabase";
import { makeRecordsBackup } from "@/lib/backup";
import { buildRestoreSql, readBackup } from "../../scripts/restoreTestCopy.mjs";
import { WORKSPACE_TABLES, WORKSPACE_UNIQUE_RULES } from "../../scripts/testCopy.mjs";

const SLOW = 300000;
const STEP3 = "20270122000000_workspace_columns.sql";
const STEP4 = "20270123000000_workspace_unique_rules.sql";
const WS1 = "00000000-0000-0000-0000-000000000001";
const WS2 = "00000000-0000-0000-0000-0000000000b2";
const UNIQUE_RULES = WORKSPACE_UNIQUE_RULES.filter((name) => name !== "request_link_sessions_job_id_key");

const sql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");
const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql")).sort();

/** Every migration before step 3: the database as it is live today. */
async function databaseBeforeStep3() {
  const db = await supabaseDatabase();
  for (const name of migrationFiles().filter((file) => file < STEP3)) await db.exec(sql(name));
  return db;
}

const query = async (db, text, params = []) => {
  await as(db, null);
  return (await db.query(text, params)).rows;
};

/** Every row of the changed tables, without workspace_id, in a fixed order. */
async function snapshot(db) {
  const out = {};
  for (const table of WORKSPACE_TABLES) {
    out[table] = (await query(db, `select (to_jsonb(t) - 'workspace_id')::text as r from public.${table} t order by 1`)).map((row) => row.r);
  }
  return out;
}

/** Row counts of every table in public. */
async function allCounts(db) {
  const tables = (await query(db, "select tablename from pg_tables where schemaname = 'public' order by 1")).map((row) => row.tablename);
  const out = {};
  for (const table of tables) out[table] = (await query(db, `select count(*)::int as n from public.${table}`))[0].n;
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const normalize = (value) => JSON.stringify(value ?? null)
  .replace(/[0-9a-f]{64}/g, "<code>")
  .replace(UUID, "<id>")
  .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?/g, "<time>")
  .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:\d{2})?)?/g, "<time>");

const record = (entity, id, payload) => ({ entity, id, payload: { id, ...payload } });
const insertAs = (db, person, { entity, id, payload }) => as(db, person).then(() => attempt(db,
  "insert into public.agency_records (entity, record_id, payload) values ($1, $2, $3) returning record_id", [entity, id, payload]));

/**
 * The same saves the live app makes (dataClient: insert entity, record_id, payload; update
 * payload and updated_at; never a workspace), and the database functions it calls.
 * Returns one line per step: what came back, or the error and its code.
 */
async function appSaves(db, ids) {
  const lines = [];
  const step = async (label, run) => {
    const result = await run();
    lines.push([label, result.error ? { error: result.error.replace(/\b\d{1,2}:\d{2}\b/g, "<hh:mm>"), code: result.code } : normalize(result.rows)]);
    return result;
  };
  const call = (person, text, params) => as(db, person).then(() => attempt(db, text, params));

  await step("project", () => insertAs(db, ids.admin, record("Project", "p1", { name: "Website", client_id: "test-client" })));
  await step("task", () => insertAs(db, ids.admin, record("Task", "t1", { title: "Home page", client_id: "test-client", project_id: "p1", assigned_to: ids.staff, status: "todo" })));
  await step("task moved by staff", () => call(ids.staff,
    "update public.agency_records set payload = payload || '{\"status\":\"in_progress\"}', updated_at = now() where entity = 'Task' and record_id = 't1' returning record_id"));

  const invoiceNo = await step("next invoice number", () => call(ids.admin, "select public.next_invoice_number('invoice', 'INV', '2026-12-15') as n"));
  const number = invoiceNo.rows?.[0]?.n;
  await step("invoice", () => insertAs(db, ids.admin, record("Invoice", "inv1", { invoice_number: number, client_id: "test-client", status: "draft", currency: "INR", items: [] })));
  await step("same invoice number again", () => insertAs(db, ids.admin, record("Invoice", "inv2", { invoice_number: number, client_id: "test-client", status: "draft", currency: "INR", items: [] })));
  await step("next invoice number after", () => call(ids.admin, "select public.next_invoice_number('invoice', 'INV', '2026-12-15') as n"));

  const proposalNo = await step("next proposal number", () => call(ids.admin, "select public.next_proposal_number(2026) as n"));
  await step("proposal", () => insertAs(db, ids.admin, record("Proposal", "pr1", { proposal_number: proposalNo.rows?.[0]?.n, client_id: "test-client", status: "draft" })));
  await step("same proposal number again", () => insertAs(db, ids.admin, record("Proposal", "pr2", { proposal_number: proposalNo.rows?.[0]?.n, client_id: "test-client", status: "draft" })));

  const receiptNo = await step("next receipt number", () => call(ids.admin, "select public.next_receipt_number('RCT', '2026-12-15') as n"));
  await step("receipt", () => insertAs(db, ids.admin, record("Income", "inc1", { receipt_number: receiptNo.rows?.[0]?.n, client_id: "test-client", amount: 1000, currency: "INR", date_received: "2026-12-15" })));
  await step("same receipt number again", () => insertAs(db, ids.admin, record("Income", "inc2", { receipt_number: receiptNo.rows?.[0]?.n, client_id: "test-client", amount: 500, currency: "INR", date_received: "2026-12-15" })));

  const payslipNo = await step("next payslip number", () => call(ids.admin, "select public.next_payslip_number('PAY', '2026-12-15') as n"));
  await step("payslip", () => insertAs(db, ids.admin, record("Payslip", "ps1", { payslip_number: payslipNo.rows?.[0]?.n, person_key: "person-1", month: "2026-12", status: "draft", base_salary: 1000 })));
  await step("same payslip number again", () => insertAs(db, ids.admin, record("Payslip", "ps2", { payslip_number: payslipNo.rows?.[0]?.n, person_key: "person-2", month: "2026-12", status: "draft", base_salary: 1000 })));
  await step("same person and month again", () => insertAs(db, ids.admin, record("Payslip", "ps3", { person_key: "person-1", month: "2026-12", status: "draft", base_salary: 1000 })));

  const timer = await step("start timer", () => call(ids.staff, "select public.start_timer('{\"task_id\":\"t1\"}') ->> 'id' as id"));
  await step("second timer", () => call(ids.staff, "select public.start_timer('{\"task_id\":\"t1\"}') ->> 'id' as id"));
  await step("stop timer", () => call(ids.staff, "select (public.stop_timer($1) is not null) as stopped", [timer.rows?.[0]?.id]));
  await step("timer again after stop", () => call(ids.staff, "select (public.start_timer('{\"task_id\":\"t1\"}') ->> 'id') is not null as started"));

  const link = await step("new request link", () => call(ids.admin, "select public.admin_new_request_link('test-client') as link"));
  const code = JSON.stringify(link.rows?.[0]?.link ?? "").match(/[0-9a-f]{64}/)?.[0] || "";
  await step("request link for admin", () => call(ids.admin, "select public.admin_request_link('test-client') as link"));
  await step("request link info", () => call(null, "select * from public.request_link_info($1)", [code]));
  await step("request link start", () => call(null, "select session_id is not null as has_session, job_id is not null as has_job, error from public.request_link_start($1)", [code]));
  await step("request link off", () => call(ids.admin, "select public.admin_set_request_link_enabled('test-client', false) as link"));
  await step("request link info when off", () => call(null, "select * from public.request_link_info($1)", [code]));

  await step("staff invitation", () => call(null, "insert into public.staff_invitations (email, role, invited_by, expires_at) values ('new@example.test', 'user', $1, now() + interval '2 days') returning status", [ids.admin]));
  await step("second open staff invitation", () => call(null, "insert into public.staff_invitations (email, role, invited_by, expires_at) values ('NEW@example.test', 'user', $1, now() + interval '2 days') returning status", [ids.admin]));
  await step("customer invitation", () => call(null, "insert into public.agency_customer_invitations (email, client_record_id, customer_owner, invited_by, expires_at) values ('buyer@example.test', 'test-client', true, $1, now() + interval '2 days') returning status", [ids.admin]));
  await step("second open customer invitation", () => call(null, "insert into public.agency_customer_invitations (email, client_record_id, customer_owner, invited_by, expires_at) values ('buyer@example.test', 'test-client', false, $1, now() + interval '2 days') returning status", [ids.admin]));
  await step("second owner invitation", () => call(null, "insert into public.agency_customer_invitations (email, client_record_id, customer_owner, invited_by, expires_at) values ('other@example.test', 'test-client', true, $1, now() + interval '2 days') returning status", [ids.admin]));

  await step("task for a request", () => insertAs(db, ids.admin, record("Task", "tr1", { title: "From request", client_id: "test-client", job_request_id: "req-1", status: "todo" })));
  await step("second task for the request", () => insertAs(db, ids.admin, record("Task", "tr2", { title: "Again", client_id: "test-client", job_request_id: "req-1", status: "todo" })));

  await step("recurring expense", () => insertAs(db, ids.admin, record("RecurringExpense", "re1", { name: "Rent", category: "rent", repeat: "monthly", status: "active", amount_type: "fixed", amount: 100, first_due_date: "2026-12-01" })));
  await step("paid expense", () => insertAs(db, ids.admin, record("Expense", "e1", { recurring_expense_id: "re1", recurring_period: "2026-12-01", category: "rent", amount: 100, date: "2026-12-01" })));
  await step("same period paid again", () => insertAs(db, ids.admin, record("Expense", "e2", { recurring_expense_id: "re1", recurring_period: "2026-12-01", category: "rent", amount: 100, date: "2026-12-02" })));

  await step("notification settings", () => call(ids.staff, "insert into public.notification_settings (off_kinds) values ('{}') returning off_kinds"));
  await step("staff notifications", () => call(ids.staff, "select kind, record_entity, record_id, title from public.my_notifications() order by kind, record_id"));
  await step("mark notifications read", () => call(ids.staff, "update public.notifications set read_at = now() where recipient_id = auth.uid() returning kind"));
  await step("availability", () => call(ids.staff, "update public.agency_staff_availability set availability = 'busy' where staff_id = auth.uid() returning availability"));
  await step("bank details", () => call(ids.admin, "insert into public.agency_private_settings (bank_india) values ('{\"bank_name\":\"Test Bank\"}') on conflict (id) do update set bank_india = excluded.bank_india returning bank_india"));
  await step("email activity", () => call(null, "insert into public.agency_email_activity (recipient, email_type, status) values ('new@example.test', 'test', 'accepted') returning status"));
  await step("audit", () => call(null, "insert into public.auth_security_audit (actor_id, action) values ($1, 'test_action') returning action", [ids.admin]));
  await step("stage history", () => call(ids.staff, "select to_status, actor_role from public.task_stage_events order by id"));
  return lines;
}

const PEOPLE = { admin: { role: "admin" }, staff: { role: "user", manager: "admin" }, customer: { role: "customer" } };

describe("step 3 on today's data: every row in workspace 1, nothing else changed", () => {
  let db;
  let ids;
  let before;
  let countsBefore;
  let savesBefore;
  let workspacesBefore;

  beforeAll(async () => {
    db = await databaseBeforeStep3();
    ids = await addPeople(db, PEOPLE);
    savesBefore = await appSaves(db, ids);
    before = await snapshot(db);
    countsBefore = await allCounts(db);
    workspacesBefore = await query(db, "select id, name, slug, status from public.workspaces");
    await as(db, null);
    await db.exec(sql(STEP3));
    await db.exec(sql(STEP4));
  }, SLOW);

  it("the saves reached every changed table, so the comparison covers each of them", () => {
    for (const table of WORKSPACE_TABLES) expect([table, before[table].length > 0]).toEqual([table, true]);
  });

  it("every row of every changed table is in workspace 1", async () => {
    for (const table of WORKSPACE_TABLES) {
      const rows = await query(db, `select workspace_id::text as ws, count(*)::int as n from public.${table} group by 1`);
      expect([table, rows]).toEqual([table, [{ ws: WS1, n: before[table].length }]]);
    }
  });

  it("row counts and every value, updated_at included, are identical; no table gained or lost a row", async () => {
    expect(await snapshot(db)).toEqual(before);
    expect(await allCounts(db)).toEqual(countsBefore);
    expect(await query(db, "select id, name, slug, status from public.workspaces")).toEqual(workspacesBefore);
  });

  it("the column is not empty, defaults to workspace 1 and points at workspaces, which cannot be removed while it has rows", async () => {
    for (const table of WORKSPACE_TABLES) {
      const [column] = await query(db, `select is_nullable, column_default from information_schema.columns
        where table_schema = 'public' and table_name = $1 and column_name = 'workspace_id'`, [table]);
      expect([table, column]).toEqual([table, { is_nullable: "NO", column_default: `'${WS1}'::uuid` }]);
      const [link] = await query(db, `select confdeltype, confrelid::regclass::text as target from pg_constraint
        where conrelid = ('public.' || $1)::regclass and contype = 'f' and conkey = array[(select attnum from pg_attribute where attrelid = ('public.' || $1)::regclass and attname = 'workspace_id')]`, [table]);
      expect([table, link]).toEqual([table, { confdeltype: "r", target: "workspaces" }]);
    }
    const removed = await attempt(db, "delete from public.workspaces where id = $1", [WS1]);
    expect(removed.code).toBe("23001");
    expect(await query(db, "select count(*)::int as n from public.workspaces")).toEqual([{ n: 1 }]);
  });

  it("the live app's saves give the same results after both migrations as before", async () => {
    const after = await migratedDatabase();
    const people = await addPeople(after, PEOPLE);
    expect(await appSaves(after, people)).toEqual(savesBefore);
    // And everything they made is in workspace 1.
    for (const table of WORKSPACE_TABLES) {
      expect([table, await query(after, `select count(*)::int as n from public.${table} where workspace_id <> $1`, [WS1])]).toEqual([table, [{ n: 0 }]]);
    }
  }, SLOW);

  it("the saves really did what they should (so 'the same' means working, not failing the same way)", () => {
    const result = Object.fromEntries(savesBefore);
    for (const label of ["project", "task", "task moved by staff", "invoice", "proposal", "receipt", "payslip", "start timer", "stop timer",
      "timer again after stop", "new request link", "request link start", "staff invitation", "customer invitation", "task for a request",
      "recurring expense", "paid expense", "notification settings", "availability", "bank details", "email activity", "audit"]) {
      expect([label, result[label]?.error]).toEqual([label, undefined]);
    }
    for (const label of ["same invoice number again", "same proposal number again", "same receipt number again", "same payslip number again",
      "second open staff invitation", "second open customer invitation", "second owner invitation", "second task for the request", "same period paid again",
      "same person and month again", "second timer"]) {
      expect([label, result[label]?.code]).toEqual([label, "23505"]);
    }
    expect(result["next invoice number"]).toBe('[{"n":"INV/2026-27/0001"}]');
    expect(result["next invoice number after"]).toBe('[{"n":"INV/2026-27/0002"}]');
    expect(result["same invoice number again"].error).toMatch(/agency_records_unique_invoice_number/);
    expect(result["second task for the request"].error).toMatch(/agency_records_one_task_per_request/);
    expect(result["second open staff invitation"].error).toMatch(/staff_invitations_one_open_per_email/);
    expect(result["second timer"].error).toBe("You already have a timer running since <hh:mm> on Home page.");
    expect(result["stage history"]).toMatch(/in_progress/);
    expect(result["staff notifications"]).toMatch(/Task/);
  });
});

describe("two workspaces: rules per workspace, and the browser kept to workspace 1", () => {
  let db;
  let ids;
  beforeAll(async () => {
    db = await migratedDatabase();
    ids = await addPeople(db, PEOPLE);
    await appSaves(db, ids);
    await as(db, null);
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active')", [WS2]);
    // A row in every changed table, so each one is tried.
    await db.query("insert into public.client_request_links (client_id, code) values ('client-2', repeat('c', 64)) on conflict do nothing");
    await db.query("insert into public.task_assignment_history (task_id, user_id) values ('t-extra', $1) on conflict do nothing", [ids.staff]);
  }, SLOW);

  const server = (text, params) => as(db, null).then(() => attempt(db, text, params));

  it("every unique rule starts with workspace_id, keeps its name and its conditions; the timer rule does not", async () => {
    const defs = Object.fromEntries((await query(db, "select indexname, indexdef from pg_indexes where schemaname = 'public'")).map((row) => [row.indexname, row.indexdef]));
    for (const name of UNIQUE_RULES) expect([name, defs[name]]).toEqual([name, expect.stringMatching(/^CREATE UNIQUE INDEX \S+ ON public\.\S+ USING btree \(workspace_id, /)]);
    expect(defs.agency_records_one_running_timer).not.toMatch(/workspace_id/);
    expect(defs.agency_records_unique_invoice_number).toMatch(/WHERE \(\(entity = 'Invoice'::text\) AND/);
    expect(defs.staff_invitations_one_open_per_email).toMatch(/lower\(email\).*WHERE \(status = ANY/);
    expect(defs.request_link_sessions_job_id_key).toBe("CREATE UNIQUE INDEX request_link_sessions_job_id_key ON public.request_link_sessions USING btree (workspace_id, job_id)");
    expect(Object.keys(defs).filter((name) => name.endsWith("_ws_new"))).toEqual([]);
    // The speed indexes: a workspace copy next to the old one.
    for (const name of ["agency_records_entity_created_at", "notifications_recipient_latest", "task_stage_events_task_idx"]) {
      expect(defs[name]).not.toMatch(/workspace_id/);
      expect(defs[`${name}_by_workspace`]).toMatch(/\(workspace_id, /);
    }
  });

  it("the same invoice, proposal, receipt and payslip number: refused inside one workspace, allowed in another", async () => {
    const numbers = await query(db, `select entity, payload ->> 'invoice_number' as inv, payload ->> 'proposal_number' as pro,
      payload ->> 'receipt_number' as rct, payload ->> 'payslip_number' as pay from public.agency_records where record_id in ('inv1', 'pr1', 'inc1', 'ps1') order by entity`);
    const of = (entity) => numbers.find((row) => row.entity === entity);
    const copies = [
      ["Invoice", { invoice_number: of("Invoice").inv, client_id: "test-client", status: "draft", currency: "INR", items: [] }, "agency_records_unique_invoice_number"],
      ["Proposal", { proposal_number: of("Proposal").pro, client_id: "test-client", status: "draft" }, "agency_records_unique_proposal_number"],
      ["Income", { receipt_number: of("Income").rct, client_id: "test-client", amount: 10, currency: "INR", date_received: "2026-12-15" }, "agency_records_unique_receipt_number"],
      ["Payslip", { payslip_number: of("Payslip").pay, person_key: "b-person", month: "2026-11", status: "draft", base_salary: 1 }, "agency_records_unique_payslip_number"],
    ];
    for (const [entity, payload, rule] of copies) {
      const again = await server("insert into public.agency_records (entity, record_id, payload) values ($1, $2, $3)", [entity, `${entity}-again`, { id: `${entity}-again`, ...payload }]);
      expect([entity, again.code, again.error]).toEqual([entity, "23505", expect.stringContaining(rule)]);
      const elsewhere = await server("insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, $2, $3, $4)", [WS2, entity, `${entity}-b`, { id: `${entity}-b`, ...payload }]);
      expect([entity, elsewhere.error]).toEqual([entity, undefined]);
      const twiceInB = await server("insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, $2, $3, $4)", [WS2, entity, `${entity}-b2`, { id: `${entity}-b2`, ...payload, person_key: "b-person-2" }]);
      expect([entity, twiceInB.code]).toEqual([entity, "23505"]);
    }
  });

  it("the other rules per workspace too: a request's task, a recurring period, open invitations, request sessions", async () => {
    const ok = [
      ["insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, 'Task', 'tr-b', '{\"id\":\"tr-b\",\"title\":\"B\",\"client_id\":\"test-client\",\"job_request_id\":\"req-1\",\"status\":\"todo\"}')", [WS2]],
      ["insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, 'Expense', 'e-b', '{\"id\":\"e-b\",\"recurring_expense_id\":\"re1\",\"recurring_period\":\"2026-12-01\",\"category\":\"rent\",\"amount\":1}')", [WS2]],
      ["insert into public.staff_invitations (workspace_id, email, role, invited_by, expires_at) values ($1, 'new@example.test', 'user', $2, now() + interval '2 days')", [WS2, ids.admin]],
      ["insert into public.agency_customer_invitations (workspace_id, email, client_record_id, customer_owner, invited_by, expires_at) values ($1, 'buyer@example.test', 'test-client', true, $2, now() + interval '2 days')", [WS2, ids.admin]],
    ];
    for (const [text, params] of ok) expect([text, (await server(text, params)).error]).toEqual([text, undefined]);
    const [session] = await query(db, "select job_id from public.request_link_sessions limit 1");
    expect((await server("insert into public.request_link_sessions (workspace_id, client_id, job_id) values ($1, 'client-2', $2)", [WS2, session.job_id])).error).toBeUndefined();
    expect((await server("insert into public.request_link_sessions (client_id, job_id) values ('client-2', $1)", [session.job_id])).code).toBe("23505");
    expect((await server("insert into public.staff_invitations (workspace_id, email, role, invited_by, expires_at) values ($1, 'NEW@example.test', 'user', $2, now() + interval '2 days')", [WS2, ids.admin])).code).toBe("23505");
  });

  it("one running timer per person across all workspaces (D3)", async () => {
    await as(db, ids.staff);
    const running = (await db.query("select payload ->> 'id' as id from public.agency_records where entity = 'TimeLog' and coalesce(payload ->> 'end_time', '') = ''")).rows;
    expect(running.length).toBe(1);
    const inB = await server(`insert into public.agency_records (workspace_id, entity, record_id, payload)
      values ($1, 'TimeLog', 'tl-b', jsonb_build_object('id', 'tl-b', 'user_id', $2::text, 'task_id', 't1', 'start_time', '2026-12-30T10:00:00.000Z', 'end_time', ''))`, [WS2, ids.staff]);
    expect(inB.code).toBe("23505");
  });

  it("a browser user cannot add a row to another workspace, in any table, even where they may add rows", async () => {
    const inB = async () => Object.fromEntries(await Promise.all(WORKSPACE_TABLES.map(async (table) => [table, (await query(db, `select count(*)::int as n from public.${table} where workspace_id = $1`, [WS2]))[0].n])));
    const before = await inB();
    for (const person of [ids.admin, ids.staff, ids.customer]) {
      for (const table of WORKSPACE_TABLES) {
        const [row] = await query(db, `select (to_jsonb(t) || jsonb_build_object('workspace_id', $1::text)) as r from public.${table} t limit 1`, [WS2]);
        expect([table, Boolean(row)]).toEqual([table, true]);
        await as(db, person);
        const added = await attempt(db, `insert into public.${table} overriding system value select * from jsonb_populate_record(null::public.${table}, $1::jsonb)`, [row.r]);
        expect([table, added.error]).toEqual([table, expect.any(String)]);
        const [{ allowed }] = await query(db, "select has_table_privilege('authenticated', $1, 'INSERT') as allowed", [`public.${table}`]);
        if (allowed) expect([table, added.error]).toEqual([table, expect.stringContaining("only in workspace 1")]);
      }
    }
    expect(await inB()).toEqual(before);
  });

  it("a browser user cannot move a row to another workspace, in any table; neither can the server", async () => {
    const counts = async () => Object.fromEntries(await Promise.all(WORKSPACE_TABLES.map(async (table) => [table, (await query(db, `select count(*)::int as n from public.${table} where workspace_id = $1`, [WS1]))[0].n])));
    const before = await counts();
    for (const person of [ids.admin, ids.staff, ids.customer]) {
      for (const table of WORKSPACE_TABLES) {
        await as(db, person);
        const moved = await attempt(db, `update public.${table} set workspace_id = $1`, [WS2]);
        // Refused, or nothing the person may change.
        if (!moved.error) expect([table, moved.affected]).toEqual([table, 0]);
      }
    }
    expect(await counts()).toEqual(before);
    for (const table of WORKSPACE_TABLES) {
      const byServer = await server(`update public.${table} set workspace_id = $1 where workspace_id = $2`, [WS2, WS1]);
      expect([table, byServer.code, byServer.error]).toEqual([table, "42501", expect.stringContaining("cannot be moved")]);
    }
    // An admin may change their records, but not move them.
    await as(db, ids.admin);
    expect((await attempt(db, "update public.agency_records set workspace_id = $1 where record_id = 'p1'", [WS2])).error).toMatch(/cannot be moved to another workspace/);
  });

  it("a browser user cannot change or delete another workspace's rows, even where the access rules would let them", async () => {
    await as(db, null);
    await db.query("insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, 'Client', 'b-client', '{\"id\":\"b-client\",\"company_name\":\"B Co\"}')", [WS2]);
    await db.query("insert into public.notifications (workspace_id, recipient_id, kind, record_entity, record_id, title) values ($1, $2, 'task_assigned', 'Task', 'tb', 'In B')", [WS2, ids.staff]);
    await as(db, ids.admin);
    expect((await attempt(db, "update public.agency_records set payload = payload || '{\"company_name\":\"Changed\"}' where entity = 'Client' and record_id = 'b-client'")).error).toMatch(/only in workspace 1/);
    expect((await attempt(db, "delete from public.agency_records where entity = 'Client' and record_id = 'b-client'")).error).toMatch(/only in workspace 1/);
    await as(db, ids.staff);
    expect((await attempt(db, "update public.notifications set read_at = now() where record_id = 'tb'")).error).toMatch(/only in workspace 1/);
    expect(await query(db, "select payload ->> 'company_name' as name from public.agency_records where entity = 'Client' and record_id = 'b-client'")).toEqual([{ name: "B Co" }]);
    expect(await query(db, "select read_at from public.notifications where record_id = 'tb'")).toEqual([{ read_at: null }]);
  });

  it("database functions a browser user calls are refused too; the server is not", async () => {
    await as(db, null);
    await db.exec(`create function public.test_save_in_b() returns text language sql security definer set search_path = public as $$
      insert into public.agency_records (workspace_id, entity, record_id, payload) values ('${WS2}', 'Client', 'via-function', '{}') returning record_id $$;
      grant execute on function public.test_save_in_b() to authenticated;`);
    await as(db, ids.admin);
    expect((await attempt(db, "select public.test_save_in_b()")).error).toMatch(/only in workspace 1/);
    // A real one: switching a link off in B (a security definer function) is refused.
    await as(db, null);
    await db.query("update public.client_request_links set enabled = true where client_id = 'client-2'");
    await db.query("delete from public.client_request_links where client_id = 'client-b'");
    await db.query("insert into public.client_request_links (workspace_id, client_id, code) values ($1, 'client-b', repeat('d', 64))", [WS2]);
    await as(db, ids.admin);
    expect((await attempt(db, "select public.admin_set_request_link_enabled('client-b', false)")).error).toMatch(/only in workspace 1/);
    expect(await query(db, "select enabled from public.client_request_links where client_id = 'client-b'")).toEqual([{ enabled: true }]);
    // The server (service_role, or no sign-in at all) may.
    await as(db, null);
    await db.query("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false)");
    expect((await attempt(db, "select public.test_save_in_b()")).error).toBeUndefined();
    await as(db, null);
    await db.exec("drop function public.test_save_in_b()");
  });

  it("a page left open (no workspace sent) still saves, into workspace 1", async () => {
    expect((await insertAs(db, ids.admin, record("Client", "old-page", { company_name: "Saved by an old page" }))).error).toBeUndefined();
    await as(db, ids.admin);
    expect((await attempt(db, "update public.agency_records set payload = payload || '{\"notes\":\"x\"}', updated_at = now() where entity = 'Client' and record_id = 'old-page' returning record_id")).affected).toBe(1);
    expect(await query(db, "select workspace_id::text as ws from public.agency_records where entity = 'Client' and record_id = 'old-page'")).toEqual([{ ws: WS1 }]);
  });

  it("a workspace that still has rows cannot be removed; nothing is deleted with it", async () => {
    const before = await query(db, "select count(*)::int as n from public.agency_records where workspace_id = $1", [WS2]);
    expect((await server("delete from public.workspaces where id = $1", [WS2])).code).toBe("23001");
    expect(await query(db, "select count(*)::int as n from public.agency_records where workspace_id = $1", [WS2])).toEqual(before);
  });
});

describe("the workspace name follows Settings", () => {
  let db;
  let ids;
  const names = () => query(db, "select id::text, name, slug from public.workspaces order by id");
  const saveSettings = (person, id, payload) => as(db, person).then(() => attempt(db, `insert into public.agency_records (entity, record_id, payload) values ('WorkspaceSettings', $1, $2)
    on conflict (entity, record_id) do update set payload = excluded.payload, updated_at = now()`, [id, { id, ...payload }]));

  beforeAll(async () => {
    db = await migratedDatabase();
    ids = await addPeople(db, { admin: { role: "admin" } });
    await as(db, null);
    await db.query("insert into public.workspaces (id, name, slug, status) values ($1, 'Agency B', 'agency-b', 'active')", [WS2]);
  }, SLOW);

  it("a name changed in Settings changes workspaces.name in the same save; the slug stays", async () => {
    const [{ slug }] = await query(db, "select slug from public.workspaces where id = $1", [WS1]);
    expect((await saveSettings(ids.admin, "ws-settings", { workspace_name: "North Star ₹ ഡിസൈൻ" })).error).toBeUndefined();
    expect((await names())[0]).toEqual({ id: WS1, name: "North Star ₹ ഡിസൈൻ", slug });
    await saveSettings(ids.admin, "ws-settings", { workspace_name: "  Renamed Studio  " });
    expect((await names())[0]).toEqual({ id: WS1, name: "Renamed Studio", slug });
    expect((await names())[1].name).toBe("Agency B");
  });

  it("a save that does not happen leaves the name; a blank name keeps the last one; a newer duplicate record does nothing", async () => {
    await as(db, ids.admin);
    await db.exec("begin");
    await db.query("update public.agency_records set payload = payload || '{\"workspace_name\":\"Not saved\"}' where record_id = 'ws-settings'");
    await db.exec("rollback");
    expect((await names())[0].name).toBe("Renamed Studio");
    await saveSettings(ids.admin, "ws-settings", { workspace_name: "", legal_name: "" });
    expect((await names())[0].name).toBe("Renamed Studio");
    await saveSettings(ids.admin, "ws-settings", { workspace_name: "", legal_name: "Renamed Studio Pvt Ltd" });
    expect((await names())[0].name).toBe("Renamed Studio Pvt Ltd");
    await as(db, null);
    await db.query("insert into public.agency_records (entity, record_id, payload, created_at) values ('WorkspaceSettings', 'ws-newer', '{\"workspace_name\":\"A newer duplicate\"}', now() + interval '1 hour')");
    expect((await names())[0].name).toBe("Renamed Studio Pvt Ltd");
  });

  it("each workspace's own settings name only that workspace", async () => {
    await as(db, null);
    await db.query("insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, 'WorkspaceSettings', 'ws-b', '{\"workspace_name\":\"Blue Lotus\"}')", [WS2]);
    expect((await names()).map((row) => row.name)).toEqual(["Renamed Studio Pvt Ltd", "Blue Lotus"]);
    expect((await names())[1].slug).toBe("agency-b");
  });

  it("running step 3 brings workspace 1's name up to date once, and a second run changes nothing", async () => {
    await as(db, null);
    await db.query("update public.workspaces set name = 'Stale copy', updated_at = now() - interval '1 day' where id = $1", [WS1]);
    await db.exec(sql(STEP3));
    expect((await names())[0].name).toBe("Renamed Studio Pvt Ltd");
    const [{ updated }] = await query(db, "select updated_at::text as updated from public.workspaces where id = $1", [WS1]);
    await db.exec(sql(STEP3));
    expect(await query(db, "select updated_at::text as updated from public.workspaces where id = $1", [WS1])).toEqual([{ updated }]);
  });
});

describe("running the migrations twice, and stopping part way", () => {
  /** What the migrations make: columns, defaults, links, triggers, indexes and rules. */
  const shape = (db) => query(db, `
    select 'column' as kind, table_name || '.' || column_name || ' ' || is_nullable || ' ' || coalesce(column_default, '') as item
      from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id'
    union all select 'trigger', tgrelid::regclass::text || ' ' || tgname from pg_trigger where not tgisinternal and tgname like '%workspace%'
    union all select 'index', indexdef from pg_indexes where schemaname = 'public'
    union all select 'constraint', conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
    order by 1, 2`);

  it("a second run of each changes nothing: same columns, triggers, indexes, rules and rows", async () => {
    const db = await migratedDatabase();
    const ids = await addPeople(db, PEOPLE);
    await appSaves(db, ids);
    const before = { shape: await shape(db), rows: await snapshot(db) };
    await as(db, null);
    await db.exec(sql(STEP3));
    await db.exec(sql(STEP4));
    await db.exec(sql(STEP3));
    expect(await shape(db)).toEqual(before.shape);
    expect(await snapshot(db)).toEqual(before.rows);
  }, SLOW);

  /** Makes the next statement that changes `object` fail, as a lock timeout would. */
  const stopAt = (db, tag, object) => db.exec(`
    create function public.test_stop_here() returns event_trigger language plpgsql as $$
    begin
      if exists (select 1 from pg_event_trigger_ddl_commands() where object_identity = '${object}') then
        raise exception 'canceling statement due to lock timeout (test)';
      end if;
    end $$;
    create event trigger test_stop_here on ddl_command_end when tag in ('${tag}') execute function public.test_stop_here();`);
  const unstop = (db) => db.exec("drop event trigger test_stop_here; drop function public.test_stop_here();");

  it("step 3 stopped at its 14th table leaves no column and no trigger on any table, and no row changed", async () => {
    const db = await databaseBeforeStep3();
    const ids = await addPeople(db, PEOPLE);
    await appSaves(db, ids);
    const rows = await snapshot(db);
    await as(db, null);
    await stopAt(db, "ALTER TABLE", "public.notifications");
    await expect(db.exec(sql(STEP3))).rejects.toThrow(/lock timeout/);
    await unstop(db);
    expect(await query(db, "select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' and table_name <> all ($1)", [["workspace_members", "platform_audit", "backup_runs"]])).toEqual([]);
    expect(await query(db, "select tgname from pg_trigger where tgname like '%workspace_guard' or tgname = 'agency_records_sync_workspace_name'")).toEqual([]);
    expect(await snapshot(db)).toEqual(rows);
    // Run again when the app is quiet: it completes.
    await db.exec(sql(STEP3));
    expect((await query(db, "select count(*)::int as n from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id'"))[0].n).toBe(WORKSPACE_TABLES.length + 3);
  }, SLOW);

  it("step 4 stopped part way keeps every old rule as it was, with no half-built index", async () => {
    const db = await databaseBeforeStep3();
    await db.exec(sql(STEP3));
    const before = await shape(db);
    await stopAt(db, "CREATE INDEX", "public.task_stage_events_actor_idx_by_workspace");
    await expect(db.exec(sql(STEP4))).rejects.toThrow(/lock timeout/);
    await unstop(db);
    expect(await shape(db)).toEqual(before);
  }, SLOW);

  it("both wait at most 5 seconds for a busy table, and only for themselves", async () => {
    for (const name of [STEP3, STEP4]) expect(sql(name)).toMatch(/perform set_config\('lock_timeout', '5s', true\);/);
    const db = await databaseBeforeStep3();
    await db.exec(sql(STEP3));
    await db.exec(sql(STEP4));
    expect((await db.query("show lock_timeout")).rows[0].lock_timeout).toBe("0");
  }, SLOW);

  it("each stops with a clear message when run before the step it needs", async () => {
    const db = await databaseBeforeStep3();
    await expect(db.exec(sql(STEP4))).rejects.toThrow(/Run 20270122000000_workspace_columns.sql first/);
    await db.exec("delete from public.workspace_members; delete from public.workspaces;");
    await expect(db.exec(sql(STEP3))).rejects.toThrow(/Workspace 1 is missing/);
  }, SLOW);
});

describe("backups carry the workspace", () => {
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

  it("every backed-up table with the column holds workspace_id for every row", async () => {
    const backup = readBackup((await makeRecordsBackup({ rpc: rpcAs(ids.admin), createdBy: { id: ids.admin } })).bytes);
    const withColumn = backup.tables.filter((table) => table.columns.includes("workspace_id")).map((table) => table.name).sort();
    expect(withColumn).toEqual(WORKSPACE_TABLES.filter((name) => !["staff_invitations", "agency_customer_invitations", "client_request_links", "request_link_sessions"].includes(name)).concat("workspace_members").sort());
    for (const table of backup.tables.filter((item) => item.columns.includes("workspace_id"))) {
      expect([table.name, table.rows.every((row) => row.workspace_id === WS1)]).toEqual([table.name, true]);
    }
  });

  it("a backup made before this step (no workspace_id anywhere) restores, with every row in workspace 1", async () => {
    const backup = readBackup((await makeRecordsBackup({ rpc: rpcAs(ids.admin), createdBy: { id: ids.admin } })).bytes);
    const old = {
      ...backup,
      tables: backup.tables
        .filter((table) => !["workspaces", "workspace_members"].includes(table.name))
        .map((table) => ({ ...table, columns: table.columns.filter((column) => column !== "workspace_id"), rows: table.rows.map(({ workspace_id: _ws, ...row }) => row) })),
    };
    const rowsBefore = await snapshot(db);
    // Empty the tables (as a new test project would be), then restore the old backup.
    await as(db, null);
    await db.exec(`set session_replication_role = replica; ${old.tables.filter((t) => WORKSPACE_TABLES.includes(t.name)).map((t) => `delete from public.${t.name};`).join(" ")} set session_replication_role = origin;`);
    expect(await restore(old)).toBe("");
    const rowsAfter = await snapshot(db);
    for (const table of old.tables.filter((t) => WORKSPACE_TABLES.includes(t.name))) {
      expect([table.name, rowsAfter[table.name]]).toEqual([table.name, rowsBefore[table.name]]);
      expect([table.name, await query(db, `select count(*)::int as n from public.${table.name} where workspace_id <> $1`, [WS1])]).toEqual([table.name, [{ n: 0 }]]);
    }
  }, SLOW);
});
