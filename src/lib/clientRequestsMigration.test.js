// The client requests migration, read as text. Its behaviour (tasks made by the
// database, the limit, repeats, who sees what) was also run on a real Postgres.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA, requiredSchemaItems, MAX_SCHEMA_ITEMS } from "./schemaCheck";
import { CLIENT_REQUESTS_MIGRATION } from "./clientRequests";

const dir = resolve(__dirname, "../../supabase/migrations");
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const policy = (sql, name) => {
  const start = sql.indexOf(`drop policy if exists ${name} on public.agency_records;`);
  return strip(sql.slice(start, sql.indexOf("\n  );\n", sql.indexOf(`create policy ${name}`, start)) + 6));
};
const fn = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  return strip(sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start) + 5) + 3));
};
const NAMES = ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"];

describe("client requests migration", () => {
  const sql = read(CLIENT_REQUESTS_MIGRATION);
  const recurring = read("20270114000000_recurring_expenses.sql");
  const notifications = read("20270116000000_notifications.sql");
  const portal = read("20261115000000_customer_portal_release_1.sql");
  const code = strip(sql);

  it("has the latest access rules: no later migration restates them (the update rule: see 20270119000000)", () => {
    const later = readdirSync(dir).filter((name) => name.endsWith(".sql") && name > CLIENT_REQUESTS_MIGRATION);
    for (const name of later) {
      const text = read(name).replace(/create policy agency_records_update_member/g, name === "20270119000000_task_approval.sql" ? "" : "$&");
      expect(text, name).not.toMatch(/create policy agency_records_(select|insert|update|delete|read)/i);
    }
  });

  it("restates the latest read, insert and update rules without losing anything", () => {
    const readBefore = "'RecurringExpense' )";
    for (const name of NAMES) {
      const now = policy(sql, name);
      const before = policy(recurring, name);
      // Take out what was added: what is left must be the earlier rule, word for word.
      const back = now
        .split("'RecurringExpense', 'RequestIntake', 'RequestComment' )").join(readBefore)
        .split("'RecurringExpense', 'RequestIntake' )").join(readBefore);
      expect(back).toBe(before);
    }
  });

  it("the private record is admins only everywhere; comments are written only by admins", () => {
    expect(policy(sql, NAMES[0])).toContain("'RecurringExpense', 'RequestIntake' )");
    expect(policy(sql, NAMES[0])).not.toContain("RequestComment");
    expect(policy(sql, NAMES[1]).match(/'RequestIntake', 'RequestComment'/g)).toHaveLength(1);
    // Update has the list twice: who may change a record, and what it may become.
    expect(policy(sql, NAMES[2]).match(/'RequestIntake', 'RequestComment'/g)).toHaveLength(2);
  });

  it("customers: the latest rule, plus their own company's comments, and nothing private", () => {
    const now = policy(sql, "agency_records_customer_read");
    const before = policy(read("20261228100000_portal_posts.sql"), "agency_records_customer_read");
    expect(now.replace(", 'RequestComment' )", " )")).toBe(before);
    expect(now).not.toMatch(/RequestIntake|'Client'|'Task'/);
  });

  it("restates the work list and delivery rules with only the request link added", () => {
    const work = fn(sql, "sync_portal_work_item");
    const workBefore = fn(portal, "sync_portal_work_item");
    expect(work).toContain("record_id = nullif(task_payload ->> 'job_request_id', '')");
    // The old project lookup is still there, as the fallback.
    expect(work).toContain("and payload ->> 'project_id' = project_id and payload ->> 'client_id' = client_id order by created_at limit 1;");
    expect(work.length).toBeGreaterThan(workBefore.length);
    const delivery = fn(sql, "prepare_customer_job_delivery");
    expect(delivery).toContain("or task.payload ->> 'job_request_id' = new.payload ->> 'job_id'");
    expect(delivery.replace(/ and \( task\.payload ->> 'project_id' = job_payload ->> 'project_id' or task\.payload ->> 'job_request_id' = new\.payload ->> 'job_id' \)/, " and task.payload ->> 'project_id' = job_payload ->> 'project_id'")
      .replace("'A task delivery must belong to the request''s task or project.'", "'A task delivery must belong to the associated job project.'"))
      .toBe(fn(portal, "prepare_customer_job_delivery"));
  });

  it("restates the notifications: new requests announced once, links to Client requests", () => {
    const now = fn(sql, "agency_records_notify");
    expect(now).not.toContain("/projects?request=");
    expect(now).not.toContain("'New request from '");
    expect(now).toContain("'ready_to_deliver'");
    expect(now).toContain("'request_comment'");
    // Everything else is as before: the payslip and lead parts, word for word.
    const tail = (text) => text.slice(text.indexOf("elsif new.entity = 'Lead'"));
    expect(tail(now)).toBe(tail(fn(notifications, "agency_records_notify")));
    expect(code).toContain("when (new.entity in ('Task', 'SocialPost', 'JobRequest', 'JobDelivery', 'Lead', 'Payslip', 'RequestComment'))");
  });

  it("a request is never lost: the intake runs after the save and catches every failure", () => {
    const intake = fn(sql, "request_intake_after_save");
    expect(code).toContain("create trigger agency_records_request_intake after insert or update of payload on public.agency_records");
    expect(intake).toMatch(/exception when others then raise warning 'Client request intake skipped/);
    expect(intake).toContain("'outcome', 'task_failed'");
  });

  it("exactly one task per request: a fixed id, and a unique index even from two tabs", () => {
    expect(code).toContain("create unique index if not exists agency_records_one_task_per_request on public.agency_records ((payload ->> 'job_request_id')) where entity = 'Task'");
    expect(fn(sql, "request_task_id")).toContain("md5('request-task:' || job_id)::uuid::text");
    expect(fn(sql, "request_intake_after_save")).toContain("on conflict (entity, record_id) do nothing");
  });

  it("repeats need the same title AND the same non-empty message within 10 minutes", () => {
    const intake = fn(sql, "request_intake_after_save");
    expect(intake).toContain("if btrim(coalesce(p ->> 'description', '')) <> '' then");
    expect(intake).toContain("btrim(coalesce(r.payload ->> 'title', '')) = btrim(coalesce(p ->> 'title', ''))");
    expect(intake).toContain("btrim(coalesce(r.payload ->> 'description', '')) = btrim(p ->> 'description')");
    expect(intake).toContain("interval '10 minutes'");
  });

  it("the month is counted in Indian time, by the same rule as the page", () => {
    expect(fn(sql, "request_intake_after_save")).toContain("to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM')");
    const used = fn(sql, "request_plan_used");
    for (const part of ["coalesce(i.payload ->> 'task_id', '') <> ''", "'extra', 'false') <> 'true'", "'repeat', 'false') <> 'true'", "<> 'not_taken_up'"]) expect(used).toContain(part);
  });

  it("only admins: the client setting, linking a task, a client's answer, delivery outside the portal, WhatsApp approval", () => {
    expect(fn(sql, "enforce_client_intake_admin_only")).toContain("'intake_mode', 'intake_staff_id', 'intake_project_id', 'intake_days', 'intake_monthly_jobs'");
    for (const name of ["link_request_task", "record_quote_answer", "mark_request_delivered"]) expect(fn(sql, name)).toContain("if not public.is_agency_admin() then");
    expect(fn(sql, "stamp_whatsapp_post_approval")).toContain("if auth.uid() is not null and not public.is_agency_admin() then");
    // Who entered it and when: set by the database, never by the browser.
    expect(fn(sql, "stamp_whatsapp_post_approval")).toContain("'entered_by', auth.uid()");
    expect(fn(sql, "record_quote_answer")).toContain("'entered_by', auth.uid()");
    // The admin's note about the answer stays off the request the client reads.
    expect(fn(sql, "record_quote_answer")).not.toContain("quote_decline_reason");
  });

  it("comments: the client on their own company's sent requests, or an admin; never staff", () => {
    const comment = fn(sql, "add_request_comment");
    expect(comment).toContain("job ->> 'client_id' is distinct from public.current_portal_client_id()");
    expect(comment).toContain("raise exception 'Only the client or an administrator can comment here.'");
  });

  it("portal status for our team only, never customers", () => {
    expect(fn(sql, "client_portal_statuses")).toContain("if not public.is_active_agency_staff() then");
  });

  it("is in the schema check", () => {
    expect(REQUIRED_SCHEMA[CLIENT_REQUESTS_MIGRATION]).toEqual(expect.arrayContaining([
      "function:request_intake_after_save", "trigger:agency_records_request_intake", "function:link_request_task",
      "function:add_request_comment", "function:record_quote_answer", "function:mark_request_delivered", "function:client_portal_statuses",
    ]));
    for (const item of REQUIRED_SCHEMA[CLIENT_REQUESTS_MIGRATION]) {
      const [kind, name] = item.split(":");
      expect(code).toContain(kind === "trigger" ? `create trigger ${name}` : `create or replace function public.${name}(`);
    }
    expect(requiredSchemaItems().length).toBeLessThanOrEqual(MAX_SCHEMA_ITEMS);
  });
});
