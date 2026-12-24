// Text checks on the payments migration and the Stripe functions. They cannot run
// here (they need a database and Deno), so the rules that matter are checked as text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { REQUIRED_SCHEMA } from "@/lib/schemaCheck";

const sql = readFileSync("supabase/migrations/20270107000000_invoice_payments.sql", "utf8");
const webhook = readFileSync("supabase/functions/stripe-webhook/index.ts", "utf8");
const checkout = readFileSync("supabase/functions/create-checkout-session/index.ts", "utf8");
const fn = (name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
};

describe("payments migration", () => {
  it("two people recording a payment at once: the invoice row is locked, so the second sees the first", () => {
    const check = fn("enforce_invoice_payment");
    const lock = check.indexOf("for update");
    expect(lock).toBeGreaterThan(-1);
    // The other payments are added up only after the lock is held.
    expect(check.indexOf("invoice_payment_total(target, new.record_id)")).toBeGreaterThan(lock);
    expect(check).toMatch(/raise exception 'This payment is % more than the balance of %\. Nothing was saved\.'/);
    expect(check).toContain("errcode = '23514'");
  });

  it("refuses payments on drafts, cancelled invoices, proformas and templates", () => {
    const check = fn("enforce_invoice_payment");
    expect(check).toContain("in ('draft', 'cancelled')");
    expect(check).toContain("invoice ->> 'invoice_type' = 'proforma'");
    expect(check).toContain("is_template");
  });

  it("counts TDS with cash, and runs before every Income insert or update", () => {
    expect(fn("invoice_payment_total")).toMatch(/payload ->> 'amount'.*\+.*payload ->> 'tds_amount'/s);
    expect(sql).toMatch(/create trigger agency_records_enforce_invoice_payment\s+before insert or update on public\.agency_records\s+for each row\s+when \(new\.entity = 'Income'\)/);
  });

  it("keeps the stored status in step, never touching invoices marked paid before payments", () => {
    const sync = fn("sync_invoice_paid_status");
    expect(sync).toContain("'paid_by_payments', true");
    expect(sync).toMatch(/status = 'paid' and coalesce\(invoice ->> 'paid_by_payments', 'false'\) = 'true'/);
    expect(sql).toMatch(/after insert or update or delete on public\.agency_records/);
  });

  it("numbers receipts from the locked counter, never repeated, for admins and the Stripe webhook", () => {
    const numbers = fn("next_receipt_number");
    expect(numbers).toContain("insert into public.agency_number_sequences");
    expect(numbers).toContain("on conflict (kind, year) do update");
    expect(numbers).toContain("public.is_agency_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role'");
    expect(numbers).toContain("length(result) > 16");
    expect(sql).toContain("create unique index if not exists agency_records_unique_receipt_number");
    expect(sql).toContain("revoke all on function public.next_receipt_number(text, date) from public, anon;");
  });

  it("locks the payment schedule once an invoice is sent", () => {
    expect(fn("enforce_invoice_lock")).toContain("'payment_schedule'");
  });

  it("is listed in the startup check", () => {
    expect(REQUIRED_SCHEMA["20270107000000_invoice_payments.sql"]).toEqual(expect.arrayContaining([
      "function:enforce_invoice_payment", "trigger:agency_records_enforce_invoice_payment",
      "trigger:agency_records_sync_invoice_payment_status", "function:next_receipt_number",
    ]));
  });
});

describe("Stripe", () => {
  it("records a Card payment with an id from the checkout session, so it is never recorded twice", () => {
    expect(webhook).toContain("const recordId = `stripe-${session.id}`;");
    expect(webhook).toContain('method: "card"');
    expect(webhook).toMatch(/insertError\?\.code === "23505"\) return Response\.json\(\{ received: true, duplicate: true \}\)/);
    // It no longer just marks the invoice paid: the database does that from the payments.
    expect(webhook).not.toMatch(/status: "paid"/);
  });

  it("checkout charges the live balance: what the invoice asks for less the payments recorded", () => {
    expect(checkout).toContain('.eq("payload->>invoice_id", invoiceId)');
    expect(checkout).toContain("const owed = Math.round((payable - credited) * 100) / 100;");
  });
});
