import { describe, it, expect, beforeEach } from "vitest";
import { buildStatements, statementInvoices, whatsappMessage } from "./statements";

const inv = (id, extra = {}) => ({
  id, invoice_number: `INV/2026-27/${id}`, client_id: "c1", status: "sent", currency: "INR", issue_date: "2026-10-01", due_date: "2026-10-15",
  subtotal: 1000, tax_amount: 0, total_amount: 1000, advance_paid: 0, balance_due: 1000, ...extra,
});
const pay = (id, invoiceId, amount, date, extra = {}) => ({ id, invoice_id: invoiceId, amount, date_received: date, tds_amount: 0, ...extra });
const sumOpen = (statement) => Math.round(statement.open.reduce((sum, item) => sum + item.balance, 0) * 100) / 100;

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
});

describe("client statements", () => {
  it("leaves out drafts, proformas, templates, cancelled invoices and other clients", () => {
    const list = [
      inv("1"), inv("2", { status: "draft" }), inv("3", { invoice_type: "proforma" }), inv("4", { is_template: true }),
      inv("5", { status: "cancelled" }), inv("6", { client_id: "c2" }),
    ];
    expect(statementInvoices(list, "c1").map((item) => item.id)).toEqual(["1"]);
  });

  it("shows opening, invoices, payments, TDS and closing; closing equals the open balances", () => {
    const invoices = [
      inv("1", { issue_date: "2026-08-01", due_date: "2026-08-15", total_amount: 5000, balance_due: 5000 }),
      inv("2", { issue_date: "2026-11-05", due_date: "2026-11-20", total_amount: 3000, balance_due: 3000 }),
      inv("3", { issue_date: "2026-11-10", due_date: "2027-01-10", total_amount: 2000, balance_due: 2000 }),
    ];
    const income = [
      pay("p1", "1", 2000, "2026-09-01"),
      pay("p2", "1", 900, "2026-11-12", { tds_amount: 100 }),
      pay("p3", "2", 3000, "2026-11-25"),
      pay("p4", "3", 500, "2027-01-05"), // after the end date: left out
    ];
    const [statement] = buildStatements({ clientId: "c1", invoices, incomeEntries: income, from: "2026-11-01", to: "2026-12-31" });
    expect(statement.currency).toBe("INR");
    expect(statement.opening).toBe(3000);
    expect(statement.totals).toEqual({ invoiced: 5000, paid: 3900, tds: 100, markedPaid: 0 });
    expect(statement.closing).toBe(4000);
    expect(sumOpen(statement)).toBe(statement.closing);
    expect(statement.rows.map((row) => [row.date, row.kind, row.balance])).toEqual([
      ["2026-11-05", "invoice", 6000], ["2026-11-10", "invoice", 8000], ["2026-11-12", "payment", 7100], ["2026-11-12", "tds", 7000], ["2026-11-25", "payment", 4000],
    ]);
  });

  it("splits overdue amounts into 1–30, 31–60 and over 60 days on the end date", () => {
    const invoices = [
      inv("a", { due_date: "2026-12-31", total_amount: 100, balance_due: 100 }),
      inv("b", { due_date: "2026-12-01", total_amount: 200, balance_due: 200 }),
      inv("c", { due_date: "2026-11-01", total_amount: 300, balance_due: 300 }),
      inv("d", { due_date: "2026-10-31", total_amount: 400, balance_due: 400 }),
    ];
    const [statement] = buildStatements({ clientId: "c1", invoices, from: "2026-10-01", to: "2026-12-31" });
    expect(statement.ageing).toEqual({ current: 100, d1_30: 200, d31_60: 300, over60: 400 });
    expect(statement.overdue).toBe(900);
  });

  it("one statement per currency", () => {
    const invoices = [inv("1"), inv("2", { currency: "AED", total_amount: 500, balance_due: 500 })];
    const statements = buildStatements({ clientId: "c1", invoices, from: "2026-10-01", to: "2026-12-31" });
    expect(statements.map((s) => [s.currency, s.closing])).toEqual([["AED", 500], ["INR", 1000]]);
  });

  it("an older invoice marked paid without payments counts as paid on its paid date", () => {
    const invoices = [inv("1", { status: "paid", paid_date: "2026-10-20" })];
    const [statement] = buildStatements({ clientId: "c1", invoices, from: "2026-10-01", to: "2026-12-31" });
    expect(statement.totals.markedPaid).toBe(1000);
    expect(statement.closing).toBe(0);
    expect(statement.open).toEqual([]);
  });

  it("an advance still deducted reduces what the invoice asks for", () => {
    const invoices = [inv("1", { total_amount: 1000, advance_paid: 400, balance_due: 600 })];
    const [statement] = buildStatements({ clientId: "c1", invoices, from: "2026-10-01", to: "2026-12-31" });
    expect(statement.closing).toBe(600);
  });

  it("the closing balance always equals the sum of open balances (many mixed cases)", () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const dates = ["2026-04-03", "2026-06-15", "2026-08-31", "2026-10-01", "2026-11-11", "2026-12-24", "2027-01-15"];
    const pick = (list) => list[Math.floor(random() * list.length)];
    for (let round = 0; round < 50; round += 1) {
      const invoices = [];
      const income = [];
      for (let i = 0; i < 8; i += 1) {
        const total = Math.round(random() * 100000) / 100;
        const status = pick(["sent", "sent", "paid", "cancelled", "draft", "overdue"]);
        invoices.push(inv(`r${round}-${i}`, { issue_date: pick(dates), due_date: pick(dates), total_amount: total, balance_due: total, currency: pick(["INR", "AED"]), status, paid_by_payments: random() > 0.5 }));
        let left = total;
        for (let k = 0; k < 3; k += 1) {
          const amount = Math.round(left * random() * 50) / 100;
          const tds = Math.round(amount * 0.1 * 100) / 100;
          if (amount + tds > left) break;
          left = Math.round((left - amount - tds) * 100) / 100;
          income.push(pay(`p${round}-${i}-${k}`, `r${round}-${i}`, amount, pick(dates), { tds_amount: tds }));
        }
      }
      for (const statement of buildStatements({ clientId: "c1", invoices, incomeEntries: income, from: pick(dates.slice(0, 4)), to: pick(dates.slice(3)) })) {
        expect(statement.closing).toBeCloseTo(sumOpen(statement), 2);
        expect(statement.closing).toBeCloseTo(statement.rows.length ? statement.rows.at(-1).balance : statement.opening, 2);
      }
    }
  });

  it("writes a short WhatsApp message", () => {
    const invoices = [inv("1", { due_date: "2026-11-15" })];
    const [statement] = buildStatements({ clientId: "c1", invoices, from: "2026-10-01", to: "2026-12-31" });
    const text = whatsappMessage(statement, { clientName: "Kochi Foods", agencyName: "Pumpkin", from: "2026-10-01", to: "2026-12-31" });
    expect(text).toContain("Hi Kochi Foods,");
    expect(text).toContain("Balance due: ₹1,000.00 (₹1,000.00 overdue)");
    expect(text).toContain("• INV/2026-27/1: ₹1,000.00");
    expect(text).toContain("Thank you, Pumpkin");
  });
});
