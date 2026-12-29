// The recurring expenses migration, read as text: admin-only access, one payment per due date, no Payroll.
import { TASK_APPROVAL_MIGRATION } from "./taskApproval";
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA, requiredSchemaItems, MAX_SCHEMA_ITEMS } from "./schemaCheck";
import { RECURRING_EXPENSE_MIGRATION } from "./recurringExpenses";

const dir = resolve(__dirname, "../../supabase/migrations");
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const policy = (sql, name) => {
  const start = sql.indexOf(`drop policy if exists ${name} on public.agency_records;`);
  return strip(sql.slice(start, sql.indexOf("\n  );\n", sql.indexOf(`create policy ${name}`, start)) + 6));
};
const NAMES = ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"];
const ADDED = "'Lead', 'LeadValue', 'LeadActivity', 'RecurringExpense' )";
const BEFORE = "'Lead', 'LeadValue', 'LeadActivity' )";

describe("recurring expenses migration", () => {
  const sql = read(RECURRING_EXPENSE_MIGRATION);
  const leads = read("20270112000000_leads.sql");
  const code = strip(sql);
  // The next migration to restate the rules, keeping everything (checked in its own test).
  const RESTATED_IN = "20270117000000_client_requests.sql";

  it("was the latest version of the access rules until 20270117000000 restated them (see clientRequestsMigration.test.js)", () => {
    // 20270119000000 restates the update rule again, keeping every line but the Task branch (taskApproval.test.js).
    const later = readdirSync(dir).filter((name) => name.endsWith(".sql") && name > RECURRING_EXPENSE_MIGRATION && name !== RESTATED_IN && name !== TASK_APPROVAL_MIGRATION);
    for (const name of later) expect(read(name)).not.toMatch(/create policy agency_records_/);
  });

  it("leads.sql holds the latest version of the three rules (no later migration changes them)", () => {
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql") && name > "20270112000000_leads.sql" && name !== RECURRING_EXPENSE_MIGRATION && name !== RESTATED_IN && name !== TASK_APPROVAL_MIGRATION);
    for (const name of files) for (const rule of NAMES) expect(read(name)).not.toContain(`create policy ${rule}`);
  });

  it("restates each rule exactly as before, with RecurringExpense added to the admin-only list", () => {
    for (const name of NAMES) {
      const now = policy(sql, name);
      expect(now.split(ADDED).join(BEFORE)).toBe(policy(leads, name));
    }
    expect(policy(sql, NAMES[0]).split(ADDED)).toHaveLength(2);
    expect(policy(sql, NAMES[1]).split(ADDED)).toHaveLength(2);
    // Update has the list twice: who may change a record, and what it may become.
    expect(policy(sql, NAMES[2]).split(ADDED)).toHaveLength(3);
  });

  it("gives staff no way in: RecurringExpense is named nowhere else in the rules", () => {
    for (const name of NAMES) expect(policy(sql, name).match(/RecurringExpense/g)).toHaveLength(name === NAMES[2] ? 2 : 1);
    for (const name of NAMES) expect(policy(sql, name)).toMatch(/public\.is_active_agency_staff\(\) and \( public\.is_agency_admin\(\) or/);
  });

  it("customers: their rules only list the types they may reach, and none is RecurringExpense", () => {
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql"));
    for (const name of files) {
      const text = read(name);
      for (const match of text.matchAll(/create policy (agency_records_customer_\w+)[\s\S]*?;\n/g)) {
        expect(match[0]).not.toMatch(/entity not in/);
        expect(match[0]).not.toContain("RecurringExpense");
      }
    }
  });

  it("delete stays admin-only: no new delete rule", () => {
    expect(code).not.toMatch(/for delete/);
  });

  it("refuses a second Expense for the same recurring expense and due date", () => {
    expect(code).toContain("create unique index if not exists agency_records_unique_recurring_expense_period on public.agency_records ((payload ->> 'recurring_expense_id'), (payload ->> 'recurring_period')) where entity = 'Expense' and nullif(payload ->> 'recurring_expense_id', '') is not null;");
  });

  it("never allows the Payroll category, and never links a Payroll expense", () => {
    expect(code).toContain("if coalesce(new.payload ->> 'category', '') = 'payroll' then raise exception 'Salaries come from Payroll.");
    expect(code).toContain("raise exception 'Salary and Payroll expenses cannot be linked to a recurring expense.'");
    expect(code).toContain("'monthly', 'every_2_months', 'quarterly', 'every_6_months', 'yearly'");
    expect(code).toContain("'active', 'paused', 'stopped'");
  });

  it("the check runs on every save and its function cannot be called directly", () => {
    expect(code).toContain("create trigger agency_records_enforce_recurring_expense_rules before insert or update on public.agency_records for each row execute function public.enforce_recurring_expense_rules();");
    expect(code).toContain("revoke all on function public.enforce_recurring_expense_rules() from public, anon, authenticated;");
  });

  it("is in the database check, within the item limit", () => {
    expect(REQUIRED_SCHEMA[RECURRING_EXPENSE_MIGRATION]).toEqual(["function:enforce_recurring_expense_rules", "trigger:agency_records_enforce_recurring_expense_rules"]);
    expect(requiredSchemaItems().length).toBeLessThanOrEqual(MAX_SCHEMA_ITEMS);
  });
});

describe("money rules", () => {
  it("nothing that counts money reads recurring expenses", () => {
    const src = resolve(__dirname, "..");
    for (const file of ["pages/Financials.jsx", "pages/FinancialReports.jsx", "lib/reports.js", "lib/money.js", "lib/monthlyTotals.js", "pages/Targets.jsx"]) {
      expect(readFileSync(resolve(src, file), "utf8")).not.toMatch(/RecurringExpense\b|recurringExpenses/);
    }
  });
});
