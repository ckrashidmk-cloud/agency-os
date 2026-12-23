import { sumInBase } from "@/lib/money";

/** "YYYY-MM" of a date string, or "" if it can't be read. */
export function monthOf(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}/.test(value)) return value.slice(0, 7);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 7);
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

/** Total of paid invoices in `month`, in the workspace currency (see paidInvoiceBaseForMonth). */
export function paidInvoiceTotalForMonth(invoices, month) {
  return paidInvoiceBaseForMonth(invoices, month).total;
}
