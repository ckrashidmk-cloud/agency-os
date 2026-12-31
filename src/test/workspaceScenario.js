// Saves made the way the live app makes them, for the workspaces migration tests: run the
// same list on a database before and after a migration, and the results must match.
import { addPeople, as, attempt } from "@/test/pgDatabase";

const run = async (db, text, params = []) => {
  await as(db, null);
  return (await db.query(text, params)).rows;
};

/** Row counts of every table in public. */
export async function allCounts(db) {
  const tables = (await run(db, "select tablename from pg_tables where schemaname = 'public' order by 1")).map((row) => row.tablename);
  const out = {};
  for (const table of tables) out[table] = (await run(db, `select count(*)::int as n from public.${table}`))[0].n;
  return out;
}

/** Every row of these tables, without workspace_id, in a fixed order. */
export async function tableRows(db, tables) {
  const out = {};
  for (const table of tables) {
    out[table] = (await run(db, `select (to_jsonb(t) - 'workspace_id')::text as r from public.${table} t order by 1`)).map((row) => row.r);
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
export const normalize = (value) => JSON.stringify(value ?? null)
  .replace(/[0-9a-f]{64}/g, "<code>")
  .replace(UUID, "<id>")
  .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?/g, "<time>")
  .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:\d{2})?)?/g, "<time>");

export const record = (entity, id, payload) => ({ entity, id, payload: { id, ...payload } });
export const insertAs = (db, person, { entity, id, payload }) => as(db, person).then(() => attempt(db,
  "insert into public.agency_records (entity, record_id, payload) values ($1, $2, $3) returning record_id", [entity, id, payload]));

/**
 * The same saves the live app makes (dataClient: insert entity, record_id, payload; update
 * payload and updated_at; never a workspace), and the database functions it calls.
 * Returns one line per step: what came back, or the error and its code.
 */
export async function appSaves(db, ids) {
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

export const PEOPLE = { admin: { role: "admin" }, staff: { role: "user", manager: "admin" }, customer: { role: "customer" } };

/** The same people on any database: every kind of person the role checks tell apart. */
export async function addEveryKind(db) {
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
