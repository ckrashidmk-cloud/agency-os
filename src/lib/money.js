// Per-record currency and totals in the workspace currency.
//
// Invoices, proposals, projects and income store their own `currency` when created
// (the client's, else the workspace's). A record with no currency is an older one
// and uses the workspace currency; it is never rewritten.
//
// A record in another currency also stores, once someone enters a rate:
//   exchange_rate  workspace units for 1 unit of the record's currency
//   base_amount    the amount in the workspace currency
//   base_currency  the workspace currency at that time
// Rates are typed in by people; they are never fetched or guessed.
//
// Totals add base amounts. A record in another currency without a base amount in
// the current workspace currency is left out, and listed so the page can say so.
import { currencyCode } from "@/lib/format";
import { countsInTotals, incomePart, taxFraction } from "@/lib/invoices";
import { canTakePayments, invoicePaymentState } from "@/lib/payments";

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const positive = (value) => {
  const number = Number(value);
  return value !== "" && value != null && Number.isFinite(number) && number > 0 ? number : null;
};

/** The currency a record is in; older records without one use the workspace currency. */
export function recordCurrency(record, workspace = currencyCode()) {
  return record?.currency || workspace;
}

export function isForeignCurrency(record, workspace = currencyCode()) {
  return recordCurrency(record, workspace) !== workspace;
}

/** The currency a new record for this client should store. */
export function currencyForClient(client, workspace = currencyCode()) {
  return client?.currency || workspace;
}

/**
 * The record's amount in the workspace currency, or null when it is in another
 * currency and has no usable base amount (no rate yet, or a base in an old workspace currency).
 */
export function baseAmountOf(record, amountField, workspace = currencyCode()) {
  const amount = Number(record?.[amountField]) || 0;
  if (!isForeignCurrency(record, workspace)) return amount;
  if (record.base_currency && record.base_currency !== workspace) return null;
  const base = positive(record.base_amount);
  if (base != null) return base;
  const rate = positive(record.exchange_rate);
  return rate != null && record.base_currency === workspace ? round2(amount * rate) : null;
}

/**
 * Add records in the workspace currency.
 * @returns {{ total: number, missing: object[] }} `missing` are the records left out.
 */
export function sumInBase(records, amountField, workspace = currencyCode()) {
  let total = 0;
  const missing = [];
  for (const record of records || []) {
    const base = baseAmountOf(record, amountField, workspace);
    if (base == null) missing.push(record);
    else total += base;
  }
  return { total: round2(total), missing };
}

/**
 * "2 invoices in AED are not included: add an exchange rate", one sentence per
 * currency, or [] when nothing was left out.
 */
export function missingRateNotices(missing, { one, many }, workspace = currencyCode()) {
  const byCurrency = new Map();
  for (const record of missing || []) {
    const code = recordCurrency(record, workspace);
    byCurrency.set(code, (byCurrency.get(code) || 0) + 1);
  }
  return [...byCurrency].map(([code, count]) => ({
    currency: code,
    count,
    text: `${count} ${count === 1 ? one : many} in ${code} ${count === 1 ? "is" : "are"} not included: add an exchange rate`,
  }));
}

/**
 * The fields to save for an amount in `currency`. In the workspace currency there is
 * no rate; otherwise the rate and base are kept only when given (a draft may have none).
 * `base` wins over `rate` when both are given (Log Income asks for the amount received).
 */
export function exchangeFields({ currency, amount, rate, base }, workspace = currencyCode()) {
  if (!currency || currency === workspace) {
    return { exchange_rate: null, base_amount: null, base_currency: null };
  }
  const value = Number(amount) || 0;
  const baseValue = positive(base);
  const rateValue = positive(rate);
  if (baseValue != null) {
    return { exchange_rate: value > 0 ? Number((baseValue / value).toFixed(6)) : rateValue, base_amount: round2(baseValue), base_currency: workspace };
  }
  if (rateValue != null) {
    return { exchange_rate: rateValue, base_amount: round2(value * rateValue), base_currency: workspace };
  }
  return { exchange_rate: null, base_amount: null, base_currency: null };
}

/**
 * An invoice's balance due and the tax inside it, in the workspace currency, or
 * null when it is in another currency without a usable rate. The balance is what
 * is collected through this invoice: an advance was counted where it was received.
 * @returns {{ gross: number, tax: number } | null}
 */
export function invoiceBaseParts(invoice, workspace = currencyCode()) {
  const baseTotal = baseAmountOf(invoice, "total_amount", workspace);
  if (baseTotal == null) return null;
  const { share } = incomePart(invoice);
  const gross = round2(baseTotal * share);
  return { gross, tax: round2(gross * taxFraction(invoice)) };
}

/**
 * Balances due of invoices in the workspace currency, with the tax inside them.
 * Proformas and templates are never counted.
 * @returns {{ total: number, tax: number, missing: object[] }}
 */
export function sumInvoices(invoices, workspace = currencyCode()) {
  let total = 0;
  let tax = 0;
  const missing = [];
  for (const invoice of (invoices || []).filter(countsInTotals)) {
    const parts = invoiceBaseParts(invoice, workspace);
    if (!parts) { missing.push(invoice); continue; }
    total += parts.gross;
    tax += parts.tax;
  }
  return { total: round2(total), tax: round2(tax), missing };
}

/**
 * Income for the money pages: paid invoices plus logged income, in base amounts.
 * An invoice linked from any income entry is replaced by that entry, never counted twice.
 * Each item has `base` (what was received), `tax` (the tax inside it) and `net`
 * (base less tax): income and profit use `net`, so tax is never counted as profit.
 * Proformas and templates never count. `invoices` (all of them) lets a linked
 * entry find its invoice's tax even when that invoice is not marked paid.
 * @returns {{ items: {date, base, tax, net, record, kind}[], missingInvoices: object[], missingIncome: object[] }}
 */
export function incomeItems(paidInvoices, incomeEntries, workspace = currencyCode(), { invoices = [] } = {}) {
  const linked = new Set((incomeEntries || []).map((entry) => entry.invoice_id).filter(Boolean));
  const byId = new Map([...(invoices || []), ...(paidInvoices || [])].map((invoice) => [invoice.id, invoice]));
  const items = [];
  const missingInvoices = [];
  const missingIncome = [];
  for (const invoice of (paidInvoices || []).filter(countsInTotals)) {
    if (linked.has(invoice.id)) continue;
    const parts = invoiceBaseParts(invoice, workspace);
    if (!parts) missingInvoices.push(invoice);
    else items.push({ date: invoice.paid_date || invoice.updated_date || invoice.created_date, base: parts.gross, tax: parts.tax, net: round2(parts.gross - parts.tax), record: invoice, kind: "invoice" });
  }
  for (const entry of incomeEntries || []) {
    const cash = baseAmountOf(entry, "amount", workspace);
    const tds = tdsBaseOf(entry, workspace);
    if (cash == null || tds == null) { missingIncome.push(entry); continue; }
    // TDS the client deducted is income too (tax paid on our behalf), shown apart from cash.
    const base = round2(cash + tds);
    const linkedInvoice = entry.invoice_id ? byId.get(entry.invoice_id) : null;
    const tax = linkedInvoice ? round2(base * taxFraction(linkedInvoice)) : 0;
    items.push({ date: entry.date_received, base, cash, tds, tax, net: round2(base - tax), record: entry, kind: "income" });
  }
  return { items, missingInvoices, missingIncome };
}

/** TDS on a payment in the workspace currency (0 if none), or null when it has no rate. */
export function tdsBaseOf(entry, workspace = currencyCode()) {
  const tds = Number(entry?.tds_amount) || 0;
  if (!tds) return 0;
  if (!isForeignCurrency(entry, workspace)) return tds;
  const rate = positive(entry.exchange_rate);
  if (rate == null || (entry.base_currency && entry.base_currency !== workspace)) return null;
  return round2(tds * rate);
}

/**
 * What is still owed on open invoices, in the workspace currency: each invoice's
 * live balance (what it asks for, less payments and TDS), with the tax inside it.
 * Proformas, templates, drafts, cancelled and paid invoices are not counted.
 * @returns {{ total: number, tax: number, missing: object[], open: object[] }}
 */
export function sumOpenBalances(invoices, incomeEntries, workspace = currencyCode()) {
  let total = 0;
  let tax = 0;
  const missing = [];
  const open = [];
  for (const invoice of (invoices || []).filter(canTakePayments)) {
    const state = invoicePaymentState(invoice, incomeEntries);
    if (!(state.balance > 0)) continue;
    open.push(invoice);
    const baseTotal = baseAmountOf(invoice, "total_amount", workspace);
    if (baseTotal == null) { missing.push(invoice); continue; }
    const totalAmount = Number(invoice.total_amount) || 0;
    const base = totalAmount > 0 ? round2(state.balance * (baseTotal / totalAmount)) : state.balance;
    total += base;
    tax += round2(base * taxFraction(invoice));
  }
  return { total: round2(total), tax: round2(tax), missing, open };
}

/**
 * Records whose base amounts are in a currency other than `workspace`. While any
 * exist, the workspace currency cannot be changed (stored base amounts are not converted).
 */
export function recordsWithOtherBase(records, nextWorkspace) {
  return (records || []).filter((record) => record?.base_currency && record.base_currency !== nextWorkspace && positive(record.base_amount) != null);
}
