// The leads migration, read as text: who can read and change leads, values and activity.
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
const fn = (code, name) => code.slice(code.indexOf(`create or replace function public.${name}(`), code.indexOf("$$;", code.indexOf(`create or replace function public.${name}(`)));
const NAMES = ["agency_records_read_active_members", "agency_records_insert_member", "agency_records_update_member"];
const TYPES = "'SalaryAdvance', 'Lead', 'LeadValue', 'LeadActivity' )";

const READ = "or (entity = 'Lead' and public.is_lead_member(payload)) or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text) or (entity = 'LeadActivity' and public.can_see_lead(payload ->> 'lead_id')) ";
const INSERT = "or (entity = 'Lead' and payload ->> 'owner_id' = auth.uid()::text) or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text) or ( entity = 'LeadActivity' and payload ->> 'by' = auth.uid()::text and public.can_see_lead(payload ->> 'lead_id') ) ";
const UPDATE = "or (entity = 'Lead' and public.is_lead_member(payload)) or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text) ";

describe("leads migration", () => {
  const sql = read("20270112000000_leads.sql");
  const before = read("20270110000000_payroll.sql");
  const code = strip(sql);

  it("all three lead types are left out of the general staff access in every rule", () => {
    expect(policy(sql, NAMES[0]).split(TYPES)).toHaveLength(2);
    expect(policy(sql, NAMES[1]).split(TYPES)).toHaveLength(2);
    expect(policy(sql, NAMES[2]).split(TYPES)).toHaveLength(3);
  });

  it("otherwise keeps each rule exactly as the payroll migration left it", () => {
    const back = (text) => text.replace(READ, "").replace(INSERT, "").split(UPDATE).join("").split(TYPES).join("'SalaryAdvance' )");
    for (const name of NAMES) expect(back(policy(sql, name))).toBe(policy(before, name));
  });

  it("admin: every rule lets admins through first", () => {
    for (const name of NAMES) expect(policy(sql, name)).toMatch(/public\.is_active_agency_staff\(\) and \( public\.is_agency_admin\(\) or/);
    expect(fn(code, "can_see_lead")).toContain("select public.is_agency_admin() or exists");
  });

  it("staff: leads they own or help on; values only of leads they own; activity of leads they can see", () => {
    expect(policy(sql, NAMES[0])).toContain(READ.trim());
    const member = fn(code, "is_lead_member");
    expect(member).toContain("lead_payload ->> 'owner_id' = auth.uid()::text");
    expect(member).toContain("lead_payload -> 'helper_ids' ? auth.uid()::text");
    // Helpers are not owners: the value rule looks at owner_id only.
    expect(policy(sql, NAMES[0]).match(/entity = 'LeadValue'[^)]*\)/)[0]).not.toContain("helper_ids");
  });

  it("staff: add leads only as owner, alone; never change who works on a lead or a won lead's client", () => {
    expect(policy(sql, NAMES[1])).toContain(INSERT.trim());
    const rules = fn(code, "enforce_lead_rules");
    expect(rules).toContain("raise exception 'Only an administrator can add other people to a lead.'");
    expect(rules).toContain("new.payload -> 'owner_id' is distinct from old.payload -> 'owner_id'");
    expect(rules).toContain("raise exception 'Only an administrator can change who works on a lead.'");
    expect(rules).toContain("raise exception 'Only an administrator can change the client a lead became.'");
    // Activity is never changed by staff.
    expect(policy(sql, NAMES[2])).not.toContain("entity = 'LeadActivity'");
  });

  it("lost needs a reason, and every stage change is logged by the database, never by hand", () => {
    const rules = fn(code, "enforce_lead_rules");
    expect(rules).toContain("stage not in ('new', 'contacted', 'meeting', 'proposal_sent', 'won', 'lost')");
    expect(rules).toContain("if stage = 'lost' and nullif(btrim(coalesce(new.payload ->> 'lost_reason', '')), '') is null then raise exception 'Give a reason when a lead is lost.'");
    const log = fn(code, "log_lead_stage");
    expect(log).toContain("if tg_op = 'UPDATE' and from_stage = to_stage then return new;");
    expect(log).toContain("'by', coalesce(auth.uid()::text, '')");
    expect(code).toContain("create trigger agency_records_log_lead_stage after insert or update on public.agency_records for each row when (new.entity = 'Lead')");
    const activity = fn(code, "enforce_lead_activity_rules");
    expect(activity).toContain("security invoker");
    expect(activity).toContain("if new.payload ->> 'type' in ('created', 'stage') and current_user in ('authenticated', 'anon') then raise exception");
  });

  it("a lead's value always carries the lead's current owner", () => {
    expect(fn(code, "enforce_lead_value_owner")).toContain("new.payload := new.payload || jsonb_build_object('owner_id', coalesce(lead_owner, ''))");
    expect(fn(code, "sync_lead_value_owner")).toContain("where entity = 'LeadValue' and record_id = new.record_id");
  });

  it("customers and signed-out visitors: every rule needs active agency staff, and the helpers are not theirs", () => {
    for (const name of NAMES) expect(policy(sql, name)).toMatch(/(using|with check) \( public\.is_active_agency_staff\(\) and/);
    for (const name of NAMES) expect(policy(sql, name)).toContain(" to authenticated ");
    expect(code).toContain("revoke all on function public.is_lead_member(jsonb) from public, anon;");
    expect(code).toContain("revoke all on function public.can_see_lead(text) from public, anon;");
  });

  it("is in the startup check", () => {
    expect(REQUIRED_SCHEMA["20270112000000_leads.sql"]).toHaveLength(12);
  });
});
