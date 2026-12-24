// The database cannot run in these tests, so this checks the migration's text and
// mirrors its number rule in JavaScript.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA } from "./schemaCheck";

const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20270106000000_invoice_numbers.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const numberFunction = code.slice(code.indexOf("function public.next_invoice_number"), code.indexOf("$$;", code.indexOf("function public.next_invoice_number")));
const lockFunction = code.slice(code.indexOf("function public.enforce_invoice_lock"), code.indexOf("$$;", code.indexOf("function public.enforce_invoice_lock")));
const lockedKeys = lockFunction.slice(lockFunction.indexOf("locked_keys text[] := array["), lockFunction.indexOf("];", lockFunction.indexOf("locked_keys")));

// The rule the migration implements: PREFIX/FY/at least 4 digits, never cut, at most 16 characters.
const number = (prefix, fyStart, value) => `${prefix}/${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}/${String(value).length < 4 ? String(value).padStart(4, "0") : value}`;

describe("invoice numbers migration", () => {
  it("makes numbers like INV/2026-27/0001, never cutting longer ones", () => {
    expect(number("INV", 2026, 1)).toBe("INV/2026-27/0001");
    expect(number("INV", 2026, 12345)).toBe("INV/2026-27/12345");
    expect(number("INV", 2026, 9999).length).toBe(16);
    expect(numberFunction).toMatch(/case when length\(next_value::text\) < 4 then lpad\(next_value::text, 4, '0'\) else next_value::text end/);
    expect(numberFunction).toMatch(/if length\(result\) > 16 then\s+raise exception/);
  });

  it("works out the financial year from the issue date, April to March", () => {
    expect(numberFunction).toMatch(/extract\(month from target_date\) >= 4/);
    expect(numberFunction).toMatch(/lpad\(\(\(fy_start \+ 1\) % 100\)::text, 2, '0'\)/);
  });

  it("is admin-only, checks its inputs and uses the locked counter per series, prefix and year", () => {
    expect(numberFunction).toMatch(/security definer/);
    expect(numberFunction).toMatch(/if not public\.is_agency_admin\(\) then/);
    expect(numberFunction).toMatch(/series not in \('invoice', 'proforma'\)/);
    expect(numberFunction).toMatch(/prefix !~ '\^\[A-Z0-9\]\{1,3\}\$'/);
    expect(numberFunction).toMatch(/insert into public\.agency_number_sequences as seq/);
    expect(numberFunction).toMatch(/'invoice:' \|\| series \|\| ':' \|\| prefix/);
    expect(numberFunction).toMatch(/on conflict \(kind, year\) do update\s+set last_value = greatest\(seq\.last_value, highest_existing\) \+ 1/);
    expect(code).toMatch(/revoke all on function public\.next_invoice_number\(text, text, date\) from public, anon;/);
  });

  it("never repeats a number in the new format, and leaves older numbers alone", () => {
    expect(code).toMatch(/create unique index if not exists agency_records_unique_invoice_number/);
    expect(code).toMatch(/where entity = 'Invoice'\s+and \(payload ->> 'invoice_number'\) ~ '\^\[A-Z0-9\]\{1,3\}\/\[0-9\]\{4\}-\[0-9\]\{2\}\/\[0-9\]\+\$'/);
  });

  it("locks a sent invoice's number, client, items and tax, but not its status, paid date or rate", () => {
    for (const key of ["invoice_number", "invoice_type", "client_id", "items", "tax_enabled", "tax_type", "tax_rate", "total_amount", "currency", "issue_date"]) {
      expect(lockedKeys).toContain(`'${key}'`);
    }
    for (const key of ["status", "paid_date", "exchange_rate", "base_amount", "cancel_reason", "notes", "terms"]) {
      expect(lockedKeys).not.toContain(`'${key}'`);
    }
    expect(lockFunction).toMatch(/if old_status = 'draft'/);
    expect(lockFunction).toMatch(/cannot go back to draft/);
    expect(code).toMatch(/create trigger agency_records_enforce_invoice_lock\s+before update on public\.agency_records/);
  });

  it("is listed in the startup database check", () => {
    expect(REQUIRED_SCHEMA["20270106000000_invoice_numbers.sql"]).toEqual([
      "function:next_invoice_number", "function:enforce_invoice_lock", "trigger:agency_records_enforce_invoice_lock",
    ]);
  });
});
