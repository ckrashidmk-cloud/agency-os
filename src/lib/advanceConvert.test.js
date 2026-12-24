import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ store: {}, creates: [], updates: [], rpc: vi.fn(), failOnce: null }));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...args) => mocks.rpc(...args) }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    create: async (data) => {
      const fail = mocks.failOnce?.(name, data);
      if (fail) { mocks.failOnce = null; throw fail; }
      if (mocks.store[`${name}:${data.id}`]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[`${name}:${data.id}`] = data;
      mocks.creates.push([name, data]);
      return data;
    },
    update: async (id, patch) => {
      mocks.store[`${name}:${id}`] = { ...mocks.store[`${name}:${id}`], ...patch, id };
      mocks.updates.push([name, id, patch]);
      return mocks.store[`${name}:${id}`];
    },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import {
  advancePaymentIdFor, convertAdvanceToPayment, convertProblem, revisedIdFor, revisedInvoiceData, unrecordedAdvance,
} from "./advanceConvert";

const original = {
  id: "i1", invoice_number: "INV/2026-27/0004", status: "sent", client_id: "c-in", issue_date: "2026-12-01", sent_date: "2026-12-01",
  due_date: "2026-12-31", currency: "INR", items: [{ description: "Logo", quantity: 1, rate: 10000, amount: 10000 }],
  subtotal: 10000, tax_amount: 0, total_amount: 10000, advance_paid: 4000, balance_due: 6000, client_snapshot: { name: "Kochi Foods" },
};
const input = { date: "2026-11-20", method: "bank_transfer", reference: "UTR1" };
const counts = () => ({
  invoices: mocks.creates.filter(([name]) => name === "Invoice").length,
  payments: mocks.creates.filter(([name]) => name === "Income").length,
});

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = { "Invoice:i1": { ...original } };
  mocks.creates = [];
  mocks.updates = [];
  mocks.failOnce = null;
  let invoiceNo = 4;
  let receiptNo = 0;
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name) => ({
    data: name === "next_receipt_number" ? `RCT/2026-27/000${++receiptNo}` : `INV/2026-27/000${++invoiceNo}`, error: null,
  }));
});

describe("which invoices have an advance to convert", () => {
  it("finds the advance on sent invoices, never on templates or cancelled ones", () => {
    expect(unrecordedAdvance(original)).toBe(4000);
    expect(unrecordedAdvance({ ...original, advance_paid: 0 })).toBe(0);
    expect(unrecordedAdvance({ ...original, is_template: true })).toBe(0);
    expect(unrecordedAdvance({ ...original, status: "cancelled" })).toBe(0);
  });

  it("explains why it cannot convert drafts, proformas, paid invoices or ones with payments", () => {
    expect(convertProblem(original, [])).toBe("");
    expect(convertProblem({ ...original, status: "draft" })).toMatch(/Mark it as sent first/);
    expect(convertProblem({ ...original, invoice_type: "proforma" })).toMatch(/Proformas do not take payments/);
    expect(convertProblem({ ...original, status: "paid" })).toMatch(/already marked paid/);
    expect(convertProblem(original, [{ id: "p" }])).toMatch(/already has payments/);
  });

  it("the revised invoice is the same bill with nothing deducted, and keeps no number or status", () => {
    const data = revisedInvoiceData(original, "2026-12-24");
    expect(data).toMatchObject({
      id: "i1-advance", status: "sent", sent_date: "2026-12-24", advance_paid: 0, balance_due: 10000, total_amount: 10000,
      revises_invoice_id: "i1", issue_date: "2026-12-01", due_date: "2026-12-31", client_snapshot: { name: "Kochi Foods" },
    });
    expect(data.invoice_number).toBeUndefined();
  });
});

describe("convert to payment", () => {
  it("makes the revised invoice, the Advance payment with a receipt, and cancels the original", async () => {
    const { revised, payment } = await convertAdvanceToPayment(mocks.store["Invoice:i1"], input, { invoicePrefix: "INV" });
    expect(revised).toMatchObject({ id: revisedIdFor(original), invoice_number: "INV/2026-27/0005", advance_paid: 0, balance_due: 10000 });
    expect(mocks.rpc).toHaveBeenCalledWith("next_invoice_number", expect.objectContaining({ series: "invoice", issue_date: "2026-12-01" }));
    expect(payment).toMatchObject({
      id: advancePaymentIdFor(original), invoice_id: "i1-advance", client_id: "c-in", amount: 4000, tds_amount: 0,
      payment_type: "advance", source: "advance", method: "bank_transfer", reference: "UTR1", date_received: "2026-11-20",
      receipt_number: "RCT/2026-27/0001", currency: "INR",
    });
    expect(mocks.store["Invoice:i1"]).toMatchObject({
      status: "cancelled", replaced_by_invoice_id: "i1-advance", advance_converted: true,
      cancel_reason: "Replaced by INV/2026-27/0005: the advance is now recorded as a payment",
    });
  });

  it("cannot happen twice: a second run with the same original makes nothing new", async () => {
    const before = { ...mocks.store["Invoice:i1"] };
    await convertAdvanceToPayment(before, input, {});
    // A second tab still showing the original as sent.
    await convertAdvanceToPayment(before, input, {});
    expect(counts()).toEqual({ invoices: 1, payments: 1 });
    // And once the original is cancelled, it refuses.
    await expect(convertAdvanceToPayment(mocks.store["Invoice:i1"], input, {})).rejects.toThrow("There is no advance to convert.");
  });

  it("a retry after a failure reuses the revised invoice instead of making a second one", async () => {
    mocks.failOnce = (name) => (name === "Income" ? new Error("network down") : null);
    await expect(convertAdvanceToPayment(original, input, {})).rejects.toThrow("network down");
    expect(mocks.store["Invoice:i1"].status).toBe("sent");
    await convertAdvanceToPayment(original, input, {});
    expect(counts()).toEqual({ invoices: 1, payments: 1 });
    expect(mocks.rpc.mock.calls.filter(([name]) => name === "next_invoice_number")).toHaveLength(1);
    expect(mocks.store["Invoice:i1"].status).toBe("cancelled");
  });

  it("an AED invoice records the rupees received for the advance", async () => {
    mocks.store["Invoice:i1"] = { ...original, currency: "AED", exchange_rate: 22.5 };
    const { payment } = await convertAdvanceToPayment(mocks.store["Invoice:i1"], { ...input, base: "91000" }, {});
    expect(payment).toMatchObject({ currency: "AED", amount: 4000, base_amount: 91000, base_currency: "INR" });
  });

  it("asks for the date and method", async () => {
    await expect(convertAdvanceToPayment(original, { method: "upi" }, {})).rejects.toThrow("Enter the date");
    await expect(convertAdvanceToPayment(original, { date: "2026-11-20" }, {})).rejects.toThrow("Choose how");
    expect(counts()).toEqual({ invoices: 0, payments: 0 });
  });
});
