// Advances deducted on an invoice (advance_paid) before payments existed.
//
// Such an advance is not an Income record and has no receipt. "Convert to
// payment" replaces the invoice with a revised copy that deducts nothing, and
// records the advance on that copy as an Advance payment with a receipt.
//
// It cannot happen twice: the revised copy and the payment have fixed record
// ids made from the original's id, so a second click, a retry or a second tab
// finds the records already made instead of making new ones, and the original
// ends cancelled.

import { db } from "@/lib/dataClient";
import { nowISO, todayISO } from "@/lib/format";
import { exchangeFields, recordCurrency } from "@/lib/money";
import { displayNumber, isNumberTaken, isRealInvoice, nextInvoiceNumber, round2 } from "@/lib/invoices";
import { DEFAULT_RECEIPT_PREFIX, ReceiptNumberingNotReadyError, nextReceiptNumber } from "@/lib/payments";

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const isDuplicate = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");

/** The advance deducted on the invoice itself that is not a payment, or 0. */
export function unrecordedAdvance(invoice) {
  if (!isRealInvoice(invoice) || invoice?.status === "cancelled") return 0;
  return Math.max(0, round2(number(invoice?.advance_paid)));
}

export const revisedIdFor = (invoice) => `${invoice.id}-advance`;
export const advancePaymentIdFor = (invoice) => `${invoice.id}-advance-payment`;

/**
 * Why "Convert to payment" cannot be used on this invoice, or "" when it can.
 * `payments` are the payments already linked to it.
 */
export function convertProblem(invoice, payments = []) {
  if (!unrecordedAdvance(invoice)) return "There is no advance to convert.";
  if (invoice.invoice_type === "proforma") return "Proformas do not take payments. Record the advance on the invoice made from this proforma.";
  if (invoice.status === "draft" || !invoice.status) return "Mark it as sent first. A draft cannot take payments.";
  if (invoice.status === "paid") return "This invoice is already marked paid, so it cannot be revised. If the advance was never logged as income, log it in Income without linking an invoice.";
  if (payments.length > 0) return "This invoice already has payments. Delete them first, convert the advance, then record them on the revised invoice.";
  if (invoice.replaced_by_invoice_id) return "This invoice has already been replaced.";
  return "";
}

const NOT_COPIED = [
  "id", "created_date", "updated_date", "created_by", "invoice_number", "status", "sent_date", "paid_date",
  "cancel_reason", "cancelled_at", "replaced_by_invoice_id", "paid_by_payments", "advance_converted",
  "stripe_session_id", "stripe_payment_intent", "viewed_date",
];

/** The revised invoice: the same bill, with no advance deducted. */
export function revisedInvoiceData(original, today = todayISO()) {
  const copy = Object.fromEntries(Object.entries(original).filter(([key]) => !NOT_COPIED.includes(key)));
  return {
    ...copy,
    id: revisedIdFor(original),
    status: "sent",
    sent_date: today,
    advance_paid: 0,
    balance_due: round2(number(original.total_amount)),
    revises_invoice_id: original.id,
    currency: recordCurrency(original),
  };
}

/** The Advance payment recorded on the revised invoice. */
export function advancePaymentData(original, revised, { date, method, reference = "", note = "", rate = "", base = "" }) {
  const amount = unrecordedAdvance(original);
  const currency = recordCurrency(original);
  return {
    id: advancePaymentIdFor(original),
    invoice_id: revised.id,
    client_id: original.client_id || null,
    source: "advance",
    amount,
    tds_amount: 0,
    date_received: date,
    payment_type: "advance",
    method,
    reference: String(reference || "").trim(),
    note: String(note || "").trim() || `Advance deducted on ${displayNumber(original)} before payments were recorded.`,
    currency,
    ...exchangeFields({ currency, amount, rate, base }),
  };
}

/**
 * Make the revised invoice, record the advance on it and cancel the original.
 * Each step reuses what an earlier attempt already made, so it is safe to retry.
 * @returns {{ revised, payment }}
 */
export async function convertAdvanceToPayment(original, input, { invoicePrefix, receiptPrefix } = {}) {
  const problem = convertProblem(original, input.payments || []);
  if (problem) throw new Error(problem);
  if (!input.date) throw new Error("Enter the date the advance was received.");
  if (!input.method) throw new Error("Choose how the advance was paid.");

  // 1. The revised invoice.
  const revisedId = revisedIdFor(original);
  let revised = await db.entities.Invoice.get(revisedId);
  if (!revised) {
    const data = revisedInvoiceData(original);
    const getNumber = () => nextInvoiceNumber({ series: "invoice", prefix: invoicePrefix, issueDate: data.issue_date });
    try {
      revised = await db.entities.Invoice.create({ ...data, invoice_number: await getNumber() });
    } catch (error) {
      if (!isNumberTaken(error)) throw error;
      // Another tab made it at the same moment, or the number was taken: check which.
      revised = await db.entities.Invoice.get(revisedId);
      if (!revised) revised = await db.entities.Invoice.create({ ...data, invoice_number: await getNumber() });
    }
  }

  // 2. The payment, with a receipt number.
  const paymentId = advancePaymentIdFor(original);
  let payment = await db.entities.Income.get(paymentId);
  if (!payment) {
    const data = advancePaymentData(original, revised, input);
    let receipt = "";
    const getReceipt = () => nextReceiptNumber({ prefix: receiptPrefix || DEFAULT_RECEIPT_PREFIX, paymentDate: data.date_received });
    try {
      receipt = await getReceipt();
    } catch (error) {
      // Before the payments migration runs, the receipt gets its number when first downloaded.
      if (!(error instanceof ReceiptNumberingNotReadyError)) throw error;
    }
    try {
      payment = await db.entities.Income.create({ ...data, ...(receipt ? { receipt_number: receipt } : {}) });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      payment = await db.entities.Income.get(paymentId);
      if (!payment) payment = await db.entities.Income.create({ ...data, receipt_number: await getReceipt() });
    }
  }

  // 3. Cancel the original.
  if (original.status !== "cancelled") {
    await db.entities.Invoice.update(original.id, {
      status: "cancelled",
      cancel_reason: `Replaced by ${revised.invoice_number}: the advance is now recorded as a payment`,
      cancelled_at: nowISO(),
      replaced_by_invoice_id: revised.id,
      advance_converted: true,
    });
  }
  return { revised, payment };
}
