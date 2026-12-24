import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA } from "./schemaCheck";

const dir = resolve(__dirname, "../../supabase/migrations");
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const policy = (sql, name) => {
  const start = sql.indexOf(`drop policy if exists ${name} on public.agency_records;`);
  return strip(sql.slice(start, sql.indexOf("\n  );\n", sql.indexOf(`create policy ${name}`, start)) + 6));
};
const NEW = ", 'RecurringInvoice', 'ServiceRate' )";

describe("recurring invoices and service rates migration", () => {
  const next = read("20270109000000_recurring_and_service_rates.sql");
  const contentRules = read("20261225000000_content_post_rules.sql");
  const projectRule = read("20270105000000_admin_only_project_create.sql");

  it("adds RecurringInvoice and ServiceRate to the admin-only read, create and change rules", () => {
    for (const name of ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"]) {
      expect(policy(next, name)).toContain(NEW);
    }
    // The update rule lists them in both its "using" and "with check" parts.
    expect(policy(next, "agency_records_update_member").split(NEW)).toHaveLength(3);
  });

  it("otherwise keeps each rule exactly as it was", () => {
    expect(policy(next, "agency_records_read_active_members").replace(NEW, " )")).toBe(policy(contentRules, "agency_records_read_active_members"));
    expect(policy(next, "agency_records_update_member").split(NEW).join(" )")).toBe(policy(contentRules, "agency_records_update_member"));
    expect(policy(next, "agency_records_insert_member").replace(NEW, " )")).toBe(policy(projectRule, "agency_records_insert_member"));
  });

  it("refuses a second draft for the same schedule and period, under a lock", () => {
    const code = strip(next);
    expect(code).toContain("pg_advisory_xact_lock(hashtextextended('recurring-invoice:' || schedule || ':' || period, 0))");
    expect(code).toMatch(/raise exception 'A draft for this recurring invoice and period already exists\.' using errcode = '23505'/);
    expect(code).toContain("before insert or update on public.agency_records");
    expect(code.match(/create policy/g)).toHaveLength(3);
    expect(code).not.toMatch(/for delete/);
  });

  it("is in the startup check", () => {
    expect(REQUIRED_SCHEMA["20270109000000_recurring_and_service_rates.sql"]).toEqual([
      "function:enforce_recurring_invoice_period",
      "trigger:agency_records_enforce_recurring_period",
    ]);
  });
});
