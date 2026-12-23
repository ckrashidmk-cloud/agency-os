import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve(__dirname, "../../supabase/migrations");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const policyIn = (sql) => {
  const start = sql.indexOf("drop policy if exists agency_records_insert_member");
  return sql.slice(start, sql.indexOf(");", sql.indexOf("create policy agency_records_insert_member", start)) + 2);
};

describe("admin-only project creation migration", () => {
  const next = readFileSync(resolve(dir, "20270105000000_admin_only_project_create.sql"), "utf8");
  const previous = readFileSync(resolve(dir, "20261225000000_content_post_rules.sql"), "utf8");

  it("adds Project to the record types only admins may create", () => {
    expect(strip(policyIn(next))).toMatch(/'MonthlyPlan', 'Campaign', 'Project' \)/);
  });

  it("otherwise keeps the insert rule exactly as it was", () => {
    const withoutProject = strip(policyIn(next)).replace(", 'Project' )", " )");
    expect(withoutProject).toBe(strip(policyIn(previous)));
  });

  it("changes only the insert rule", () => {
    const code = strip(next);
    expect(code.match(/create policy/g)).toHaveLength(1);
    expect(code).not.toMatch(/for (select|update|delete)\b/);
  });
});
