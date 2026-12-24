import { describe, it, expect, beforeEach } from "vitest";
import {
  canTakePayments, invoicePaymentState, nextSchedulePart, paymentProblem, paymentsDue, receiptFigures,
  scheduleFromForm, scheduleProblem, scheduleToForm, suggestedType,
} from "@/lib/payments";
import { incomeItems, sumOpenBalances } from "@/lib/money";
import { templateFields } from "@/lib/invoices";
import { receiptDocument } from "@/lib/receiptDocument";

const money = (value) => `₹${Number(value).toFixed(2)}`;
const invoice = (extra = {}) => ({
  id: "inv-1", invoice_number: "INV/2026-27/0001", status: "sent", currency: "INR", issue_date: "2026-12-01", due_date: "2026-12-31",
  subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [], tax_amount: 0, total_amount: 10000, advance_paid: 0, balance_due: 10000,
  ...extra,
});
const pay = (id, amount, extra = {}) => ({ id, invoice_id: "inv-1", amount, date_received: "2026-12-10", currency: "INR", ...extra });
const TODAY = "2026-12-20";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

describe("balance and status", () => {
  it("three part payments: part paid, part paid, then paid", () => {
    const inv = invoice();
    const p1 = pay("p1", 3000, { date_received: "2026-12-05" });
    const p2 = pay("p2", 3000, { date_received: "2026-12-08" });
    const p3 = pay("p3", 4000, { date_received: "2026-12-12" });
    expect(invoicePaymentState(inv, [p1], TODAY)).toMatchObject({ received: 3000, balance: 7000, status: "part_paid" });
    expect(invoicePaymentState(inv, [p1, p2], TODAY)).toMatchObject({ received: 6000, balance: 4000, status: "part_paid" });
    const done = invoicePaymentState(inv, [p3, p1, p2], TODAY);
    expect(done).toMatchObject({ received: 10000, balance: 0, status: "paid" });
    expect(done.payments.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
  });

  it("an exact final payment is allowed; one paisa more is refused with a clear message", () => {
    const state = invoicePaymentState(invoice(), [pay("p1", 6000)], TODAY);
    expect(paymentProblem({ amount: "4000", tds_amount: "", date_received: TODAY }, state, { money })).toBe("");
    expect(paymentProblem({ amount: "4000.01", tds_amount: "", date_received: TODAY }, state, { money }))
      .toBe("This is ₹0.01 more than the balance of ₹4000.00. Nothing was saved.");
    expect(suggestedType(4000, state)).toBe("final");
    expect(suggestedType(1000, state)).toBe("part");
    expect(suggestedType(5000, invoicePaymentState(invoice(), [], TODAY))).toBe("advance");
  });

  it("editing a payment gives its old amount back first", () => {
    const p1 = pay("p1", 6000);
    const state = invoicePaymentState(invoice(), [p1, pay("p2", 4000)], TODAY);
    expect(state.balance).toBe(0);
    expect(paymentProblem({ amount: "5000", date_received: TODAY }, state, { existing: p1, money })).toBe("");
    expect(paymentProblem({ amount: "6000.5", date_received: TODAY }, state, { existing: p1, money })).toMatch(/₹0\.50 more than the balance of ₹6000\.00/);
  });

  it("a deleted payment puts the balance and status back", () => {
    const inv = invoice({ status: "paid", paid_by_payments: true, paid_date: "2026-12-12" });
    const both = [pay("p1", 6000), pay("p2", 4000)];
    expect(invoicePaymentState(inv, both, TODAY)).toMatchObject({ balance: 0, status: "paid", legacyPaid: false });
    expect(invoicePaymentState(inv, both.slice(0, 1), TODAY)).toMatchObject({ balance: 4000, status: "part_paid", checkPayments: false });
  });

  it("overdue while a balance is left after the due date", () => {
    const inv = invoice({ due_date: "2026-12-15" });
    expect(invoicePaymentState(inv, [pay("p1", 2000)], TODAY)).toMatchObject({ status: "overdue", overdue: true, balance: 8000 });
    expect(invoicePaymentState(inv, [pay("p1", 10000)], TODAY)).toMatchObject({ status: "paid", overdue: false });
  });

  it("other checks: amount, negative TDS, date in the future", () => {
    const state = invoicePaymentState(invoice(), [], TODAY);
    expect(paymentProblem({ amount: "", date_received: TODAY }, state)).toBe("Enter the amount received.");
    expect(paymentProblem({ amount: "10", tds_amount: "-1", date_received: TODAY }, state)).toBe("TDS cannot be negative.");
    expect(paymentProblem({ amount: "0", tds_amount: "", date_received: TODAY }, state)).toBe("Enter the amount received, or the TDS deducted.");
    expect(paymentProblem({ amount: "10", date_received: "2099-01-01" }, state)).toBe("The payment date cannot be in the future.");
  });

  it("only sent invoices take payments", () => {
    expect(canTakePayments(invoice())).toBe(true);
    expect(canTakePayments(invoice({ status: "draft" }))).toBe(false);
    expect(canTakePayments(invoice({ status: "cancelled" }))).toBe(false);
    expect(canTakePayments(invoice({ invoice_type: "proforma" }))).toBe(false);
    expect(canTakePayments(invoice({ is_template: true }))).toBe(false);
  });
});

describe("TDS", () => {
  it("reduces the balance but is kept apart from cash; it counts as income", () => {
    const p1 = pay("p1", 9000, { tds_amount: 1000 });
    const state = invoicePaymentState(invoice(), [p1], TODAY);
    expect(state).toMatchObject({ received: 9000, tds: 1000, credited: 10000, balance: 0, status: "paid" });
    const { items } = incomeItems([], [p1], "INR", { invoices: [invoice()] });
    expect(items[0]).toMatchObject({ base: 10000, cash: 9000, tds: 1000, net: 10000 });
  });

  it("with GST on, the tax inside cash and TDS together is left out of income", () => {
    const taxed = invoice({ subtotal: 10000, tax_amount: 1800, total_amount: 11800, balance_due: 11800, taxes: [{ label: "IGST", rate: 18, amount: 1800 }] });
    const { items } = incomeItems([], [pay("p1", 10620, { tds_amount: 1180 })], "INR", { invoices: [taxed] });
    expect(items[0]).toMatchObject({ base: 11800, tax: 1800, net: 10000 });
  });
});

describe("AED invoices", () => {
  const aed = invoice({ currency: "AED", subtotal: 1000, taxable_amount: 1000, total_amount: 1000, balance_due: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" });

  it("each payment stores its AED amount and the rupees received; the balance stays in AED", () => {
    const p1 = pay("p1", 400, { currency: "AED", exchange_rate: 23, base_amount: 9200, base_currency: "INR" });
    expect(invoicePaymentState(aed, [p1], TODAY)).toMatchObject({ received: 400, balance: 600 });
    const { items, missingIncome } = incomeItems([], [p1], "INR", { invoices: [aed] });
    expect(items[0].base).toBe(9200);
    expect(missingIncome).toEqual([]);
    // What is still owed, in rupees at the invoice's rate.
    expect(sumOpenBalances([aed], [p1], "INR").total).toBe(13620);
  });

  it("a payment with no rupee amount is left out of totals until one is entered", () => {
    const p1 = pay("p1", 400, { currency: "AED" });
    const { items, missingIncome } = incomeItems([], [p1], "INR", { invoices: [aed] });
    expect(items).toEqual([]);
    expect(missingIncome).toEqual([p1]);
  });
});

describe("older invoices", () => {
  it("marked paid with no payments: counts in full, owes nothing", () => {
    const old = { id: "old", invoice_number: "INV-1", status: "paid", total_amount: 5000, paid_date: "2026-06-01" };
    expect(invoicePaymentState(old, [], TODAY)).toMatchObject({ legacyPaid: true, checkPayments: false, balance: 0, status: "paid" });
    const { items } = incomeItems([old], [], "INR");
    expect(items).toEqual([expect.objectContaining({ base: 5000, date: "2026-06-01", kind: "invoice" })]);
  });

  it("marked paid with linked payments below the total: left as it is, listed as Check payments", () => {
    const old = { id: "old", invoice_number: "INV-2", status: "paid", total_amount: 5000, paid_date: "2026-06-01" };
    const linked = { id: "in1", invoice_id: "old", amount: 3000, date_received: "2026-06-01" };
    const state = invoicePaymentState(old, [linked], TODAY);
    expect(state).toMatchObject({ checkPayments: true, balance: 0, status: "paid", legacyPaid: false });
    expect(old.status).toBe("paid");
    // Counted through its payment only, never twice.
    const { items } = incomeItems([old], [linked], "INR");
    expect(items.map((item) => item.base)).toEqual([3000]);
  });

  it("an older invoice with no breakdown uses its total", () => {
    const old = { id: "old", status: "sent", total_amount: 2500 };
    expect(invoicePaymentState(old, [{ id: "a", invoice_id: "old", amount: 500 }], TODAY)).toMatchObject({ payable: 2500, balance: 2000 });
  });
});

describe("pending uses the balance", () => {
  it("sumOpenBalances counts each open invoice's balance, not its total", () => {
    const a = invoice({ id: "a" });
    const b = invoice({ id: "b", status: "draft" });
    const c = invoice({ id: "c", invoice_type: "proforma" });
    const d = invoice({ id: "d" });
    const result = sumOpenBalances([a, b, c, d], [{ id: "x", invoice_id: "a", amount: 7500 }, { id: "y", invoice_id: "d", amount: 10000 }], "INR");
    expect(result.total).toBe(2500);
    expect(result.open.map((inv) => inv.id)).toEqual(["a"]);
  });
});

describe("payment schedule", () => {
  it("50/30/20 adds up; parts must come to 100% or the total", () => {
    const inv = invoice({ payment_schedule: scheduleFromForm([
      { label: "Advance", kind: "percent", value: "50", due_date: "2026-12-01" },
      { label: "Design", kind: "percent", value: "30", due_date: "2026-12-15" },
      { label: "Final", kind: "percent", value: "20", due_date: "2026-12-31" },
    ]) });
    expect(scheduleProblem(inv, money)).toBe("");
    expect(scheduleProblem({ ...inv, payment_schedule: inv.payment_schedule.slice(0, 2) }, money)).toBe("The payment schedule adds up to 80%. It must be 100%.");
    const amounts = invoice({ payment_schedule: [{ label: "A", amount: 6000, percent: null }, { label: "B", amount: 3000, percent: null }] });
    expect(scheduleProblem(amounts, money)).toBe("The payment schedule adds up to ₹9000.00, but the invoice asks for ₹10000.00.");
  });

  it("payments fill the parts in order, so the next part due is known; Dashboard counts it once due", () => {
    const inv = invoice({ due_date: "2027-01-31", payment_schedule: [
      { label: "Advance", percent: 50, amount: null, due_date: "2026-12-01" },
      { label: "Design", percent: 30, amount: null, due_date: "2026-12-15" },
      { label: "Final", percent: 20, amount: null, due_date: "2027-01-31" },
    ] });
    expect(nextSchedulePart(inv, 0).label).toBe("Advance");
    expect(nextSchedulePart(inv, 5000).label).toBe("Design");
    expect(nextSchedulePart(inv, 8000).label).toBe("Final");
    expect(paymentsDue([inv], [pay("p1", 5000)], "2026-12-10")).toEqual([]);
    expect(paymentsDue([inv], [pay("p1", 5000)], "2026-12-16").map(({ invoice: i }) => i.id)).toEqual(["inv-1"]);
    expect(paymentsDue([inv], [pay("p1", 8000)], "2026-12-16")).toEqual([]);
  });

  it("templates keep percentages and days after the issue date, never dates", () => {
    const fields = templateFields({ issue_date: "2026-12-01", payment_schedule: [{ label: "Advance", percent: 50, amount: null, due_date: "2026-12-01" }, { label: "Final", percent: 50, amount: null, due_date: "2026-12-31" }] });
    expect(fields.payment_schedule).toEqual([
      { label: "Advance", percent: 50, amount: null, due_days: 0 },
      { label: "Final", percent: 50, amount: null, due_days: 30 },
    ]);
    // On a new invoice the days become dates from its issue date.
    const parts = scheduleFromForm(scheduleToForm(fields.payment_schedule), { issueDate: "2027-01-10" });
    expect(parts.map((part) => part.due_date)).toEqual(["2027-01-10", "2027-02-09"]);
  });
});

describe("receipts", () => {
  it("show the amount, TDS, received to date and the balance after that payment", () => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", workspace_name: "Pumpkin" };
    const inv = invoice({ client_snapshot: { name: "Kochi Foods" } });
    const p1 = pay("p1", 3000, { date_received: "2026-12-05", receipt_number: "RCT/2026-27/0001", method: "upi", payment_type: "advance", reference: "UTR123" });
    const p2 = pay("p2", 2700, { date_received: "2026-12-08", tds_amount: 300, receipt_number: "RCT/2026-27/0002", method: "bank_transfer", payment_type: "part" });
    const state = invoicePaymentState(inv, [p1, p2], TODAY);
    expect(receiptFigures(p1, state)).toMatchObject({ cash: 3000, receivedToDate: 3000, balanceAfter: 7000 });
    expect(receiptFigures(p2, state)).toMatchObject({ cash: 2700, tds: 300, credited: 3000, receivedToDate: 5700, tdsToDate: 300, balanceAfter: 4000 });
    const doc = receiptDocument(p2, inv, state);
    expect(doc.title).toBe("PAYMENT RECEIPT");
    expect(doc.meta[0]).toEqual({ label: "Receipt no.", value: "RCT/2026-27/0002" });
    expect(doc.buyer.name).toBe("Kochi Foods");
    expect(doc.rows).toEqual([
      { label: "Amount received", amount: 2700, strong: false },
      { label: "TDS deducted by client", amount: 300 },
      { label: "Total credited", amount: 3000, strong: true },
    ]);
    expect(doc.amountWords).toBe("Rupees Two Thousand Seven Hundred Only");
    expect(doc.details).toContainEqual({ label: "Method", value: "Bank transfer" });
    expect(doc.invoice).toEqual([
      { label: "Invoice no.", value: "INV/2026-27/0001" },
      { label: "Invoice total", amount: 10000 },
      { label: "Received to date", amount: 5700 },
      { label: "TDS deducted to date", amount: 300 },
      { label: "Balance after this payment", amount: 4000, strong: true },
    ]);
  });
});
