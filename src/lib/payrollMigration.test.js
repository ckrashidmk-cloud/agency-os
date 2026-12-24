// The payroll migration, read as text: who can read and change payroll records.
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
const TYPES = ", 'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance' )";
const OWN_PAYSLIPS = "or ( entity = 'Payslip' and payload ->> 'user_id' = auth.uid()::text and payload ->> 'status' in ('approved', 'part_paid', 'paid') )";

describe("payroll migration", () => {
  const sql = read("20270110000000_payroll.sql");
  const before = read("20270109000000_recurring_and_service_rates.sql");
  const code = strip(sql);

  it("admin: all four record types are in the admin-only read, create and change rules", () => {
    for (const name of ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"]) {
      expect(policy(sql, name)).toContain(TYPES);
    }
    expect(policy(sql, "agency_records_update_member").split(TYPES)).toHaveLength(3);
  });

  it("otherwise keeps each rule exactly as the last migration left it", () => {
    const back = (text) => text.replace(OWN_PAYSLIPS + " ", "").split(TYPES).join(" )");
    for (const name of ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"]) {
      expect(back(policy(sql, name))).toBe(policy(before, name));
    }
  });

  it("staff: read only their own payslips, once approved, and never create or change payroll records", () => {
    const readRule = policy(sql, "agency_records_read_active_members");
    expect(readRule).toContain(OWN_PAYSLIPS);
    expect(readRule.match(/entity = 'Payslip'/g)).toHaveLength(1);
    expect(readRule).not.toMatch(/'draft'/);
    // No staff exception for payroll records when creating or changing.
    expect(policy(sql, "agency_records_insert_member")).not.toMatch(/entity = 'Payslip'|entity = 'Payroll|entity = 'SalaryAdvance'/);
    expect(policy(sql, "agency_records_update_member")).not.toMatch(/entity = 'Payslip'|entity = 'Payroll|entity = 'SalaryAdvance'/);
  });

  it("staff: cannot change pay fields on their own User record", () => {
    expect(code).toContain("if new.entity <> 'User' or public.is_agency_admin() then return new;");
    for (const field of ["monthly_salary", "rate_per_hour", "hourly_rate_override", "currency", "joining_date", "payment_method", "total_working_hours"]) {
      expect(code).toContain(`'${field}'`);
    }
    expect(code).toContain("raise exception 'Only an administrator can change pay details.' using errcode = '42501'");
    expect(code).toContain("before update on public.agency_records for each row when (old.entity = 'User') execute function public.enforce_user_pay_fields()");
  });

  it("customers: every rule still starts with the active agency staff check, which customers fail", () => {
    for (const name of ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"]) {
      expect(policy(sql, name)).toMatch(/(using|with check) \( public\.is_active_agency_staff\(\) and/);
    }
    const customerRule = strip(read("20261115000000_customer_portal_release_1.sql"));
    expect(customerRule).toContain("and p.role in ('admin', 'user')");
  });

  it("one payslip per person per month, under a lock; paid ones locked; only drafts deleted", () => {
    expect(code).toContain("pg_advisory_xact_lock(hashtextextended('payslip:' || person || ':' || month, 0))");
    expect(code).toContain("raise exception 'This person already has a payslip for this month.' using errcode = '23505'");
    expect(code).toContain("raise exception 'This payslip is paid and locked. Give a reason for the correction.' using errcode = '42501'");
    expect(code).toContain("raise exception 'Only draft payslips can be deleted.' using errcode = '42501'");
    expect(code.match(/create policy/g)).toHaveLength(3);
    expect(code).not.toMatch(/for delete to/);
  });

  it("numbers payslips from the locked counter, for admins only", () => {
    expect(code).toContain("if not public.is_agency_admin() then raise exception 'Only an administrator can number payslips.'");
    expect(code).toContain("values ('payslip:' || prefix, fy_start, highest_existing + 1)");
    expect(code).toContain("create unique index if not exists agency_records_unique_payslip_number");
    expect(code).toContain("grant execute on function public.next_payslip_number(text, date) to authenticated;");
  });

  it("is in the startup check", () => {
    expect(REQUIRED_SCHEMA["20270110000000_payroll.sql"]).toEqual([
      "function:enforce_user_pay_fields",
      "trigger:agency_records_enforce_user_pay_fields",
      "function:enforce_payslip_rules",
      "trigger:agency_records_enforce_payslip_rules",
      "function:prevent_deleting_issued_payslip",
      "trigger:agency_records_prevent_deleting_issued_payslip",
      "function:next_payslip_number",
    ]);
  });
});
