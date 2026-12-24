import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NumberingNotReadyError, STARTER_TEMPLATES, amountInWords, cleanPrefix, countsInTotals, displayNumber,
  dueDateFor, financialYear, hasTypedItems, invoiceTitle, invoiceTotals, isLocked, nextInvoiceNumber,
  sampleNumber, storedTotals, templateFields,
} from "./invoices";
import { incomeItems, sumInvoices } from "./money";
import { incomeForMonth } from "./monthlyTotals";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

const items = (...rates) => rates.map((rate) => ({ description: "Work", quantity: 1, rate }));

describe("invoice totals", () => {
  it("is subtotal, then discount, then tax, then total, less advance paid", () => {
    const t = invoiceTotals({ items: [{ quantity: 2, rate: 5000 }, { quantity: 12, rate: 1000 }], discount_percent: 10, tax_enabled: true, tax_type: "igst", tax_rate: 18, advance_paid: 5000 });
    expect(t.subtotal).toBe(22000);
    expect(t.discount).toBe(2200);
    expect(t.taxable).toBe(19800);
    expect(t.taxes).toEqual([{ label: "IGST", rate: 18, amount: 3564 }]);
    expect(t.total).toBe(23364);
    expect(t.advance).toBe(5000);
    expect(t.balance).toBe(18364);
  });

  it("rounds each part to 2 decimals, so CGST and SGST always add up to the tax and total shown", () => {
    // 999.99 × 9% = 89.99991 for each half.
    const t = invoiceTotals({ items: items(999.99), tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18 });
    expect(t.taxes).toEqual([{ label: "CGST", rate: 9, amount: 90 }, { label: "SGST", rate: 9, amount: 90 }]);
    expect(t.tax).toBe(180);
    expect(t.total).toBe(1179.99);
    for (const rate of [0.1, 0.2, 333.335, 1234.565, 19.99]) {
      const r = invoiceTotals({ items: items(rate, rate * 3), discount_percent: 7.5, tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18 });
      expect(Math.round((r.taxes[0].amount + r.taxes[1].amount) * 100)).toBe(Math.round(r.tax * 100));
      expect(Math.round((r.taxable + r.tax) * 100)).toBe(Math.round(r.total * 100));
      expect(Math.round((r.subtotal - r.discount) * 100)).toBe(Math.round(r.taxable * 100));
    }
  });

  it("charges no tax when tax is off, even with a rate typed, and never guesses a rate", () => {
    expect(invoiceTotals({ items: items(1000), tax_enabled: false, tax_type: "igst", tax_rate: 18 }).tax).toBe(0);
    expect(invoiceTotals({ items: items(1000), tax_enabled: true, tax_type: "igst", tax_rate: "" }).tax).toBe(0);
    expect(invoiceTotals({ items: items(1000), tax_enabled: true, tax_type: "vat", tax_rate: 5 }).taxes).toEqual([{ label: "VAT", rate: 5, amount: 50 }]);
  });

  it("never lets the advance paid go past the total", () => {
    expect(invoiceTotals({ items: items(1000), advance_paid: 5000 })).toMatchObject({ advance: 1000, balance: 0 });
  });

  it("opens an older invoice with the total it was saved with", () => {
    const old = { invoice_number: "INV-482913", status: "sent", items: [{ description: "Design", quantity: 1, rate: 1500, amount: 1500 }], total_amount: 1500 };
    expect(storedTotals(old)).toMatchObject({ subtotal: 1500, tax: 0, total: 1500, balance: 1500 });
    // Even with no items at all.
    expect(storedTotals({ total_amount: 2750, notes: "Retainer" })).toMatchObject({ total: 2750, balance: 2750, lines: [expect.objectContaining({ description: "Retainer", amount: 2750 })] });
  });
});

describe("invoice types and titles", () => {
  it("titles: TAX INVOICE only when tax is on; PROFORMA for proformas", () => {
    expect(invoiceTitle({})).toBe("INVOICE");
    expect(invoiceTitle({ tax_enabled: true })).toBe("TAX INVOICE");
    expect(invoiceTitle({ invoice_type: "proforma", tax_enabled: true })).toBe("PROFORMA INVOICE");
  });

  it("drafts show Draft; templates and proformas never count in totals", () => {
    expect(displayNumber({ status: "draft" })).toBe("Draft");
    expect(displayNumber({ invoice_number: "INV/2026-27/0001" })).toBe("INV/2026-27/0001");
    expect(countsInTotals({ status: "paid" })).toBe(true);
    expect(countsInTotals({ status: "paid", invoice_type: "proforma" })).toBe(false);
    expect(countsInTotals({ status: "paid", is_template: true })).toBe(false);
    expect(isLocked({ status: "draft" })).toBe(false);
    expect(isLocked({ status: "sent" })).toBe(true);
    expect(isLocked({ status: "sent", is_template: true })).toBe(false);
  });

  it("works out the due date from the due days", () => {
    expect(dueDateFor("2027-03-28", 7)).toBe("2027-04-04");
    expect(dueDateFor("2027-03-28", "")).toBe("");
  });
});

describe("invoice numbers", () => {
  it("financial year runs April to March", () => {
    expect(financialYear("2027-03-31")).toBe("2026-27");
    expect(financialYear("2027-04-01")).toBe("2027-28");
    expect(financialYear("2099-12-01")).toBe("2099-00");
  });

  it("prefixes are 1 to 3 capital letters or digits, which keeps numbers within 16 characters", () => {
    expect(cleanPrefix("inv")).toBe("INV");
    expect(cleanPrefix("INVOICE")).toBe("INV");
    expect(cleanPrefix("", "proforma")).toBe("PI");
    expect(cleanPrefix("A/B")).toBe("INV");
    expect(sampleNumber("INV", "2026-12-24")).toBe("INV/2026-27/0001");
    expect(sampleNumber("ZZZ", "2026-12-24").length).toBeLessThanOrEqual(16);
  });

  it("asks the database for the next number in the series, from the issue date", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "PI/2026-27/0003", error: null });
    await expect(nextInvoiceNumber({ series: "proforma", prefix: "pi", issueDate: "2026-12-24" }, { rpc })).resolves.toBe("PI/2026-27/0003");
    expect(rpc).toHaveBeenCalledWith("next_invoice_number", { series: "proforma", prefix: "PI", issue_date: "2026-12-24" });
  });

  it("says so when the numbering migration has not been run yet", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    await expect(nextInvoiceNumber({ prefix: "INV" }, { rpc })).rejects.toBeInstanceOf(NumberingNotReadyError);
    await expect(nextInvoiceNumber({ prefix: "INV" }, { rpc })).rejects.toThrow(/20270106000000_invoice_numbers\.sql/);
  });
});

describe("invoice templates", () => {
  it("keep items, units, rates, due days, advance, tax settings, notes and terms, never the client, number, dates or paid status", () => {
    const fields = templateFields({
      client_id: "c1", invoice_number: "INV/2026-27/0004", issue_date: "2026-12-01", due_date: "2026-12-08", status: "paid", paid_date: "2026-12-05",
      items: [{ description: "Posts", unit: "post", quantity: 12, rate: 1500, amount: 18000 }], due_days: 7, advance_percent: 50,
      tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18, notes: "Thanks", terms: "Net 7",
    });
    expect(fields).toMatchObject({ due_days: 7, advance_percent: 50, tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18, notes: "Thanks", terms: "Net 7" });
    expect(fields.items).toEqual([{ description: "Posts", unit: "post", hsn_sac: "", quantity: 12, rate: 1500 }]);
    for (const key of ["client_id", "invoice_number", "issue_date", "due_date", "status", "paid_date"]) expect(fields).not.toHaveProperty(key);
  });

  it("starters have rates of 0, so you enter your own prices", () => {
    expect(STARTER_TEMPLATES.map((template) => template.name)).toEqual(["Design and branding", "Monthly social media", "Website", "Blank"]);
    STARTER_TEMPLATES.forEach((template) => template.items.forEach((item) => expect(item.rate).toBe(0)));
  });

  it("knows when items have been typed (so it asks before replacing them)", () => {
    expect(hasTypedItems([{ description: "", rate: 0 }])).toBe(false);
    expect(hasTypedItems([{ description: "Logo", rate: 0 }])).toBe(true);
    expect(hasTypedItems([{ description: "", rate: 500 }])).toBe(true);
  });
});

describe("amount in words", () => {
  it("uses lakh and crore for rupees, with paise", () => {
    expect(amountInWords(120000, "INR")).toBe("Rupees One Lakh Twenty Thousand Only");
    expect(amountInWords(23364.5, "INR")).toBe("Rupees Twenty Three Thousand Three Hundred Sixty Four and Fifty Paise Only");
    expect(amountInWords(12500000, "INR")).toBe("Rupees One Crore Twenty Five Lakh Only");
    expect(amountInWords(0, "INR")).toBe("Rupees Zero Only");
  });

  it("uses dirhams and fils for AED, and millions", () => {
    expect(amountInWords(1250000.25, "AED")).toBe("UAE Dirhams One Million Two Hundred Fifty Thousand and Twenty Five Fils Only");
  });
});

// Invoices with tax, advances, proformas and AED, through the money totals.
const taxInvoice = (overrides = {}) => ({
  id: "i1", status: "paid", paid_date: "2026-12-10", currency: "INR",
  subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [{ label: "IGST", rate: 18, amount: 1800 }],
  tax_amount: 1800, total_amount: 11800, advance_paid: 0, balance_due: 11800, ...overrides,
});

describe("tax, advances and proformas in totals", () => {
  it("income and profit leave the tax out", () => {
    const { items: counted } = incomeItems([taxInvoice()], []);
    expect(counted[0]).toMatchObject({ base: 11800, tax: 1800, net: 10000 });
    expect(incomeForMonth([taxInvoice()], [], "2026-12")).toMatchObject({ total: 10000, tax: 1800, received: 11800 });
  });

  it("a paid invoice counts only its balance, with the tax inside that part", () => {
    const invoice = taxInvoice({ advance_paid: 5900, balance_due: 5900 });
    expect(incomeItems([invoice], []).items[0]).toMatchObject({ base: 5900, tax: 900, net: 5000 });
  });

  it("an income entry linked to an invoice replaces it, and its tax share is left out too", () => {
    const invoice = taxInvoice({ status: "sent", paid_date: undefined });
    const entry = { id: "e1", invoice_id: "i1", amount: 11800, date_received: "2026-12-12" };
    const result = incomeItems([], [entry], undefined, { invoices: [invoice] });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ kind: "income", base: 11800, tax: 1800, net: 10000 });
    // Marked paid as well: still counted once.
    expect(incomeItems([taxInvoice()], [entry]).items).toHaveLength(1);
  });

  it("proformas and templates never count", () => {
    expect(incomeItems([taxInvoice({ invoice_type: "proforma" }), taxInvoice({ id: "t", is_template: true })], []).items).toEqual([]);
    expect(sumInvoices([taxInvoice({ invoice_type: "proforma" })]).total).toBe(0);
  });

  it("AED with a rate counts in rupees; AED without a rate is left out and named", () => {
    const aed = taxInvoice({ currency: "AED", total_amount: 1050, tax_amount: 50, taxes: [{ label: "VAT", rate: 5, amount: 50 }], balance_due: 1050, exchange_rate: 22.7, base_amount: 23835, base_currency: "INR" });
    expect(incomeItems([aed], []).items[0]).toMatchObject({ base: 23835, tax: 1135, net: 22700 });
    const noRate = { ...aed, exchange_rate: null, base_amount: null, base_currency: null };
    expect(incomeItems([noRate], []).missingInvoices).toEqual([noRate]);
    expect(sumInvoices([noRate]).missing).toEqual([noRate]);
  });

  it("older invoices with no currency, tax or balance count their total in the workspace currency", () => {
    const old = { id: "o", status: "paid", paid_date: "2026-12-02", total_amount: 4000 };
    expect(incomeItems([old], []).items[0]).toMatchObject({ base: 4000, tax: 0, net: 4000 });
    expect(sumInvoices([old])).toMatchObject({ total: 4000, tax: 0 });
  });
});
