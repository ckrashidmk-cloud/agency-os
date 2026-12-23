// The database cannot run in these tests, so this checks the migration's text and
// mirrors its padding rule in JavaScript.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (name) => readFileSync(resolve(__dirname, "../../supabase/migrations", name), "utf8");
const fix = read("20270103000000_proposal_number_padding.sql");
const body = fix.slice(fix.indexOf("as $$"), fix.lastIndexOf("$$;"));

// The rule the migration implements: at least 3 digits, never shortened.
const pad = (value) => (String(value).length < 3 ? String(value).padStart(3, "0") : String(value));

describe("proposal number padding fix", () => {
  it("pads short numbers and never cuts long ones", () => {
    expect(["1", "42", "999", "1000", "12345"].map(pad)).toEqual(["001", "042", "999", "1000", "12345"]);
  });

  it("uses lpad only for numbers shorter than 3 digits", () => {
    const uses = body.match(/lpad\(/g) || [];
    expect(uses).toHaveLength(1);
    expect(body).toMatch(/if length\(digits\) < 3 then\s+digits := lpad\(digits, 3, '0'\);/);
    expect(body).toContain("return 'PRO-' || target_year::text || '-' || digits;");
  });

  it("replaces only the function: same name and arguments, same admin check and grants", () => {
    expect(fix).toContain("create or replace function public.next_proposal_number(for_year integer default null)");
    expect(body).toContain("if not public.is_agency_admin() then");
    expect(fix).toContain("grant execute on function public.next_proposal_number(integer) to authenticated;");
    expect(fix).not.toMatch(/create (table|unique index|policy)|drop /i);
  });

  it("leaves the original migration unchanged", () => {
    expect(read("20270102000000_proposal_numbers.sql")).toContain("lpad(next_value::text, 3, '0')");
  });
});
