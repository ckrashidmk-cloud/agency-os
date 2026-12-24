// Payments on invoices. A payment is an Income record linked by invoice_id, so
// income has one source of truth:
//   amount          cash received, in the invoice's currency
//   tds_amount      TDS the client deducted (reduces the balance; not cash)
//   date_received, payment_type (advance | part | final), method, reference, note
//   receipt_number  RCT/2026-27/0001, from the database
//   exchange_rate, base_amount, base_currency   rupees received, for other currencies
// The database refuses a payment above the balance (migration 20270107000000) and
// keeps the invoice's stored status in step. Older income entries linked to an
// invoice count as its payments.
import { supabase } from "@/lib/supabaseClient";
import { addDaysISO, todayISO } from "@/lib/format";
import { financialYear, isProforma, isRealInvoice, round2, storedTotals } from "@/lib/invoices";

export const PAYMENT_TYPES = [
  { value: "advance", label: "Advance" },
  { value: "part", label: "Part" },
  { value: "final", label: "Final" },
];
export const PAYMENT_METHODS = [
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
  { value: "card", label: "Card" },
  { value: "other", label: "Other" },
];
export const DEFAULT_RECEIPT_PREFIX = "RCT";
const label = (list, value) => list.find((item) => item.value === value)?.label || "";
export const paymentTypeLabel = (value) => label(PAYMENT_TYPES, value) || "Payment";
export const paymentMethodLabel = (value) => label(PAYMENT_METHODS, value);

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** The Income records that are payments on this invoice, oldest first. */
export function paymentsFor(invoice, incomeEntries = []) {
  if (!invoice?.id) return [];
  return (incomeEntries || [])
    .filter((entry) => entry.invoice_id === invoice.id)
    .sort((a, b) => String(a.date_received || "").localeCompare(String(b.date_received || "")) || String(a.created_date || "").localeCompare(String(b.created_date || "")));
}

/** Cash plus TDS: what a payment takes off the balance. */
export const paymentCredit = (payment) => round2(number(payment?.amount) + number(payment?.tds_amount));

/** Payments can be recorded only on sent invoices (not drafts, proformas, templates or cancelled ones). */
export function canTakePayments(invoice) {
  return isRealInvoice(invoice) && !isProforma(invoice) && !["draft", "cancelled", undefined, null, ""].includes(invoice?.status);
}

/**
 * Where an invoice stands. `payable` is what it asks for (the total, less any
 * advance deducted on the invoice itself); balance = payable - payments - TDS.
 * @returns {{ payable, received, tds, credited, balance, status, legacyPaid, checkPayments, overdue, nextPart }}
 *   status: draft | sent | part_paid | paid | overdue | cancelled.
 *   legacyPaid: marked paid before payments existed, with none recorded: it counts in full.
 *   checkPayments: marked paid before payments existed, with linked payments below what it asks for.
 */
export function invoicePaymentState(invoice, incomeEntries = [], today = todayISO()) {
  const totals = storedTotals(invoice || {});
  const payable = totals.balance;
  const payments = paymentsFor(invoice, incomeEntries);
  const received = round2(payments.reduce((sum, payment) => sum + number(payment.amount), 0));
  const tds = round2(payments.reduce((sum, payment) => sum + number(payment.tds_amount), 0));
  const credited = round2(received + tds);
  const markedPaid = invoice?.status === "paid";
  const legacyPaid = markedPaid && !invoice?.paid_by_payments && payments.length === 0;
  const checkPayments = markedPaid && !invoice?.paid_by_payments && payments.length > 0 && credited < payable - 0.005;
  // An invoice marked paid before payments existed owes nothing, as before.
  const balance = markedPaid && !invoice?.paid_by_payments ? 0 : Math.max(0, round2(payable - credited));
  let status = invoice?.status || "draft";
  if (status !== "draft" && status !== "cancelled") {
    if (balance <= 0 && payable > 0) status = "paid";
    else if (invoice?.due_date && String(invoice.due_date).slice(0, 10) < today) status = "overdue";
    else if (credited > 0) status = "part_paid";
    else status = "sent";
  }
  return {
    payable, received, tds, credited, balance, status, legacyPaid, checkPayments,
    overdue: status === "overdue",
    nextPart: nextSchedulePart(invoice, credited),
    payments,
  };
}

/**
 * Problems with a payment about to be saved, or "". `existing` is the payment
 * being edited (its old amount is given back first).
 */
export function paymentProblem({ amount, tds_amount, date_received }, state, { existing = null, money = (value) => String(value) } = {}) {
  const cash = number(amount);
  const tds = number(tds_amount);
  if (amount === "" || amount == null || !Number.isFinite(Number(amount)) || cash < 0) return "Enter the amount received.";
  if (tds_amount !== "" && tds_amount != null && (!Number.isFinite(Number(tds_amount)) || tds < 0)) return "TDS cannot be negative.";
  if (cash + tds <= 0) return "Enter the amount received, or the TDS deducted.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date_received || "")) return "Choose the payment date.";
  if (date_received > addDaysISO(todayISO(), 1)) return "The payment date cannot be in the future.";
  const room = round2(state.balance + (existing ? paymentCredit(existing) : 0));
  const credit = round2(cash + tds);
  if (credit > room + 0.005) return `This is ${money(round2(credit - room))} more than the balance of ${money(room)}. Nothing was saved.`;
  return "";
}

/** The payment type for this amount: Advance first, Final when it clears the balance, else Part. */
export function suggestedType(amount, state) {
  if (state.credited <= 0 && number(amount) < state.balance) return "advance";
  return number(amount) >= state.balance - 0.005 ? "final" : "part";
}

// --- Payment schedule ---------------------------------------------------------
// payment_schedule: [{ label, percent | amount, due_date }] on invoices; templates
// keep { label, percent | amount, due_days } (days after the issue date).

/** The schedule with each part's amount worked out, in order. */
export function scheduleParts(invoice) {
  const parts = Array.isArray(invoice?.payment_schedule) ? invoice.payment_schedule : [];
  const payable = storedTotals(invoice || {}).balance;
  let cumulative = 0;
  return parts.map((part, index) => {
    const amount = part.percent !== "" && part.percent != null && part.amount == null
      ? round2(payable * number(part.percent) / 100)
      : round2(number(part.amount));
    cumulative = round2(cumulative + amount);
    return { ...part, index, label: part.label || `Part ${index + 1}`, amount, cumulative };
  });
}

/** Whether the parts add up to what the invoice asks for, or a message. */
export function scheduleProblem(invoice, money = (value) => String(value)) {
  const parts = Array.isArray(invoice?.payment_schedule) ? invoice.payment_schedule : [];
  if (!parts.length) return "";
  const payable = storedTotals(invoice).balance;
  if (parts.some((part) => (part.percent === "" || part.percent == null) && (part.amount === "" || part.amount == null))) return "Give every part of the payment schedule a percentage or an amount.";
  if (parts.some((part) => number(part.percent ?? part.amount) < 0)) return "Payment schedule parts cannot be negative.";
  const usesPercent = parts.every((part) => part.percent !== "" && part.percent != null);
  if (usesPercent) {
    const sum = round2(parts.reduce((total, part) => total + number(part.percent), 0));
    if (Math.abs(sum - 100) > 0.005) return `The payment schedule adds up to ${sum}%. It must be 100%.`;
    return "";
  }
  const sum = round2(scheduleParts(invoice).reduce((total, part) => total + part.amount, 0));
  if (Math.abs(sum - payable) > 0.005) return `The payment schedule adds up to ${money(sum)}, but the invoice asks for ${money(payable)}.`;
  return "";
}

/** The first part not yet covered by the payments, or null. */
export function nextSchedulePart(invoice, credited) {
  return scheduleParts(invoice).find((part) => part.cumulative > number(credited) + 0.005) || null;
}

/**
 * Invoices with money owed now: the next part of their schedule is due today or
 * earlier, or the invoice is past its due date.
 */
export function paymentsDue(invoices = [], incomeEntries = [], today = todayISO()) {
  return (invoices || []).filter(canTakePayments).map((invoice) => ({ invoice, state: invoicePaymentState(invoice, incomeEntries, today) }))
    .filter(({ state }) => state.balance > 0 && (state.overdue || (state.nextPart?.due_date && state.nextPart.due_date <= today)));
}

// --- Receipt numbers ----------------------------------------------------------

export class ReceiptNumberingNotReadyError extends Error {
  constructor() {
    super("Receipt numbers are not set up in the database yet. Run the database update (migration 20270107000000_invoice_payments.sql), then try again.");
    this.name = "ReceiptNumberingNotReadyError";
  }
}

export function sampleReceiptNumber(prefix = DEFAULT_RECEIPT_PREFIX, date = todayISO()) {
  return `${prefix}/${financialYear(date)}/0001`;
}

/** The next receipt number from the database. */
export async function nextReceiptNumber({ prefix, paymentDate }, client = supabase) {
  if (!client?.rpc) throw new ReceiptNumberingNotReadyError();
  const value = String(prefix || "").trim().toUpperCase();
  const { data, error } = await client.rpc("next_receipt_number", {
    prefix: /^[A-Z0-9]{1,3}$/.test(value) ? value : DEFAULT_RECEIPT_PREFIX,
    payment_date: paymentDate || todayISO(),
  });
  if (error) {
    if (error.code === "PGRST202") throw new ReceiptNumberingNotReadyError();
    throw error;
  }
  if (!data) throw new ReceiptNumberingNotReadyError();
  return data;
}

// --- Schedule in the form -------------------------------------------------------
// Form parts: { label, kind: "percent" | "amount", value, due_date, due_days } (strings).

export const blankSchedulePart = (kind = "percent") => ({ label: "", kind, value: "", due_date: "", due_days: "" });

/** Stored parts as form parts. */
export function scheduleToForm(parts = []) {
  return (Array.isArray(parts) ? parts : []).map((part) => {
    const percent = part.percent !== null && part.percent !== undefined && part.percent !== "";
    return {
      label: part.label || "",
      kind: percent ? "percent" : "amount",
      value: String(percent ? part.percent : part.amount ?? ""),
      due_date: part.due_date || "",
      due_days: part.due_days === null || part.due_days === undefined ? "" : String(part.due_days),
    };
  });
}

/**
 * Form parts as stored: invoices keep a due date, templates "days after the issue
 * date" (worked out from the due date when one was chosen). Empty rows are dropped.
 */
export function scheduleFromForm(parts = [], { template = false, issueDate = "" } = {}) {
  return (parts || [])
    .filter((part) => String(part.value ?? "").trim() !== "" || String(part.label || "").trim())
    .map((part, index) => {
      const value = String(part.value ?? "").trim() === "" ? null : round2(Number(part.value));
      const base = {
        label: String(part.label || "").trim() || `Part ${index + 1}`,
        percent: part.kind === "percent" ? value : null,
        amount: part.kind === "amount" ? value : null,
      };
      if (template) {
        let days = part.due_days === "" || part.due_days == null ? null : Number(part.due_days);
        if (days == null && part.due_date && issueDate) {
          const utc = (date) => Date.UTC(...String(date).split("-").map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
          days = Math.max(0, Math.round((utc(part.due_date) - utc(issueDate)) / 86400000));
        }
        return { ...base, due_days: days };
      }
      return { ...base, due_date: part.due_date || (part.due_days !== "" && part.due_days != null && issueDate ? addDaysISO(issueDate, Number(part.due_days)) : "") };
    });
}

/**
 * Figures for one payment's receipt: what was received up to and including it,
 * and the balance left after it.
 */
export function receiptFigures(payment, state) {
  let cash = 0;
  let tds = 0;
  for (const item of state.payments) {
    cash = round2(cash + (Number(item.amount) || 0));
    tds = round2(tds + (Number(item.tds_amount) || 0));
    if (item.id === payment.id) break;
  }
  return {
    cash: round2(Number(payment.amount) || 0),
    tds: round2(Number(payment.tds_amount) || 0),
    credited: paymentCredit(payment),
    // Cash received up to and including this payment; TDS to date kept apart.
    receivedToDate: cash,
    tdsToDate: tds,
    balanceAfter: Math.max(0, round2(state.payable - cash - tds)),
  };
}
