import { incomeItems, sumInBase } from "@/lib/money";
import { monthISO } from "@/lib/format";

/** "YYYY-MM" of a date string, or "" if it can't be read. */
export function monthOf(value) {
  if (!value) return "";
  // A plain date ("2026-12-31") or month keeps its own month; a full timestamp
  // is read in the workspace timezone.
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(value)) return value.slice(0, 7);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : monthISO(date);
}

/**
 * Total of invoices paid in `month` ("YYYY-MM"), by paid_date.
 * A paid invoice without paid_date (older ones edited to "paid") falls back to
 * when it was last updated, which is the closest record of when it was paid.
 */
export function paidInvoicesForMonth(invoices, month) {
  return (invoices || [])
    .filter((invoice) => invoice.status === "paid")
    .filter((invoice) => monthOf(invoice.paid_date || invoice.updated_date || invoice.created_date) === month);
}

/**
 * The same total in the workspace currency, from base amounts: `{ total, missing }`,
 * where `missing` are invoices in another currency without a rate (left out).
 */
export function paidInvoiceBaseForMonth(invoices, month) {
  return sumInBase(paidInvoicesForMonth(invoices, month), "total_amount");
}

/**
 * Income for `month` ("YYYY-MM") in the workspace currency, without tax, as Financials counts it:
 * paid invoices plus logged income. An invoice linked from an income entry is
 * counted through that entry only. Records in another currency without a rate are
 * left out and returned, for the page to name.
 * @returns {{ total: number, missingInvoices: object[], missingIncome: object[] }}
 */
export function incomeForMonth(invoices, incomeEntries, month) {
  const income = incomeItems((invoices || []).filter((invoice) => invoice.status === "paid"), incomeEntries || [], undefined, { invoices });
  const inMonth = income.items.filter((item) => monthOf(item.date) === month);
  const add = (key) => Math.round(inMonth.reduce((sum, item) => sum + item[key], 0) * 100) / 100;
  return {
    // Income without tax: tax is passed on, never revenue or profit.
    total: add("net"),
    tax: add("tax"),
    received: add("base"),
    missingInvoices: income.missingInvoices.filter((invoice) => monthOf(invoice.paid_date || invoice.updated_date || invoice.created_date) === month),
    missingIncome: income.missingIncome.filter((entry) => monthOf(entry.date_received) === month),
  };
}

/** Total of paid invoices in `month`, in the workspace currency (see paidInvoiceBaseForMonth). */
export function paidInvoiceTotalForMonth(invoices, month) {
  return paidInvoiceBaseForMonth(invoices, month).total;
}
