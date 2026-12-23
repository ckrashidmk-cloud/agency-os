import { describe, it, expect, beforeEach } from "vitest";
import {
  baseAmountOf, currencyForClient, exchangeFields, incomeItems, missingRateNotices,
  recordCurrency, recordsWithOtherBase, sumInBase,
} from "./money";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

describe("record currency", () => {
  it("uses the record's own currency, and the workspace currency for older records with none", () => {
    expect(recordCurrency({ currency: "AED" })).toBe("AED");
    expect(recordCurrency({ total_amount: 100 })).toBe("INR");
  });

  it("takes a new record's currency from the client, else the workspace", () => {
    expect(currencyForClient({ currency: "AED" })).toBe("AED");
    expect(currencyForClient({ currency: "" })).toBe("INR");
    expect(currencyForClient(undefined)).toBe("INR");
  });
});

describe("totals in the workspace currency", () => {
  const inr = { id: "a", total_amount: 10000, currency: "INR" };
  const old = { id: "b", total_amount: 5000 }; // no currency: an older record
  const aedWithRate = { id: "c", currency: "AED", total_amount: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" };
  const aedNoRate = { id: "d", currency: "AED", total_amount: 2000 };

  it("INR only: adds the amounts as they are", () => {
    expect(sumInBase([inr, old], "total_amount")).toEqual({ total: 15000, missing: [] });
  });

  it("AED with a rate: adds its base amount", () => {
    expect(baseAmountOf(aedWithRate, "total_amount")).toBe(22700);
    expect(sumInBase([inr, aedWithRate], "total_amount").total).toBe(32700);
  });

  it("AED without a rate: leaves it out and lists it", () => {
    const result = sumInBase([inr, aedNoRate, { ...aedNoRate, id: "e" }], "total_amount");
    expect(result.total).toBe(10000);
    expect(result.missing.map((r) => r.id)).toEqual(["d", "e"]);
    expect(missingRateNotices(result.missing, { one: "invoice", many: "invoices" })[0].text)
      .toBe("2 invoices in AED are not included: add an exchange rate");
    expect(missingRateNotices([aedNoRate], { one: "invoice", many: "invoices" })[0].text)
      .toBe("1 invoice in AED is not included: add an exchange rate");
  });

  it("leaves out a base amount stored in an earlier workspace currency", () => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "USD" };
    expect(baseAmountOf(aedWithRate, "total_amount")).toBeNull();
  });
});

describe("linked income", () => {
  it("replaces its invoice, never counting both, and uses the amount received", () => {
    const invoice = { id: "inv1", status: "paid", currency: "AED", total_amount: 1000, base_amount: 22700, base_currency: "INR", paid_date: "2026-12-02" };
    const entry = { id: "in1", invoice_id: "inv1", currency: "AED", amount: 1000, base_amount: 22500, base_currency: "INR", date_received: "2026-12-03" };
    const { items } = incomeItems([invoice], [entry]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "income", base: 22500 });
  });

  it("still leaves the invoice out when its linked entry has no rate", () => {
    const invoice = { id: "inv1", status: "paid", currency: "AED", total_amount: 1000, base_amount: 22700, base_currency: "INR" };
    const entry = { id: "in1", invoice_id: "inv1", currency: "AED", amount: 1000 };
    const result = incomeItems([invoice], [entry]);
    expect(result.items).toEqual([]);
    expect(result.missingIncome).toEqual([entry]);
    expect(result.missingInvoices).toEqual([]);
  });
});

describe("saving a rate", () => {
  it("stores nothing for the workspace currency", () => {
    expect(exchangeFields({ currency: "INR", amount: 100, rate: "2" })).toEqual({ exchange_rate: null, base_amount: null, base_currency: null });
  });

  it("works out the base from the rate, and the rate from an amount received", () => {
    expect(exchangeFields({ currency: "AED", amount: 1000, rate: "22.7" })).toEqual({ exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" });
    expect(exchangeFields({ currency: "AED", amount: 1000, rate: "22.7", base: "22500" })).toEqual({ exchange_rate: 22.5, base_amount: 22500, base_currency: "INR" });
  });

  it("lets a draft be saved without a rate, never guessing one", () => {
    expect(exchangeFields({ currency: "AED", amount: 1000, rate: "" })).toEqual({ exchange_rate: null, base_amount: null, base_currency: null });
  });
});

describe("changing the workspace currency", () => {
  it("is blocked only by records with a base amount in another currency", () => {
    const records = [
      { id: "1", base_amount: 22700, base_currency: "INR" },
      { id: "2", currency: "AED" },
      { id: "3" },
    ];
    expect(recordsWithOtherBase(records, "USD").map((r) => r.id)).toEqual(["1"]);
    expect(recordsWithOtherBase(records, "INR")).toEqual([]);
  });
});

describe("one month's income, the same on Financials and Targets", () => {
  it("adds paid invoices and logged income, counts a linked invoice once, and names what is left out", async () => {
    const { incomeForMonth } = await import("./monthlyTotals");
    const invoices = [
      { id: "i1", status: "paid", currency: "INR", total_amount: 10000, paid_date: "2026-12-05" },
      { id: "i2", status: "paid", currency: "AED", total_amount: 1000, base_amount: 22700, base_currency: "INR", paid_date: "2026-12-06" },
      { id: "i3", status: "paid", currency: "AED", total_amount: 500, paid_date: "2026-12-07" }, // no rate
      { id: "i4", status: "sent", currency: "INR", total_amount: 9999, paid_date: "2026-12-08" }, // not paid
      { id: "i5", status: "paid", currency: "INR", total_amount: 7000, paid_date: "2026-11-30" }, // other month
    ];
    const income = [
      { id: "n1", invoice_id: "i2", currency: "AED", amount: 1000, base_amount: 22500, base_currency: "INR", date_received: "2026-12-09" },
      { id: "n2", source: "cash", amount: 3000, date_received: "2026-12-10" }, // older entry, no currency
      { id: "n3", source: "other", currency: "AED", amount: 200, date_received: "2026-12-11" }, // no rate
    ];
    const result = incomeForMonth(invoices, income, "2026-12");
    expect(result.total).toBe(10000 + 22500 + 3000);
    expect(result.missingInvoices.map((r) => r.id)).toEqual(["i3"]);
    expect(result.missingIncome.map((r) => r.id)).toEqual(["n3"]);
  });
});
