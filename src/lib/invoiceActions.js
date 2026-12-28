// What can be done with an invoice, used by both the Invoices list and the
// invoice page, so the two never disagree.
import { db } from "@/lib/dataClient";
import { formatCurrency, formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { displayNumber, isLocked, isProforma, isRealInvoice } from "@/lib/invoices";
import { canTakePayments } from "@/lib/payments";
import { unrecordedAdvance } from "@/lib/advanceConvert";

const REVISABLE = ["sent", "viewed", "overdue"];

/**
 * A sent invoice can be revised or cancelled until payments are recorded on it,
 * and never while it still deducts an advance that is not a payment.
 */
export function canReviseOrCancel(invoice, payments = []) {
  return isLocked(invoice) && REVISABLE.includes(invoice?.status) && payments.length === 0 && !unrecordedAdvance(invoice);
}

/** Only drafts can be deleted (and templates, from their own page). */
export const canDeleteInvoice = (invoice) => isRealInvoice(invoice) && (invoice?.status || "draft") === "draft";

/** Record payment / Mark as paid: a sent invoice with something left to pay, once payments have loaded. */
export const canRecordPayment = (invoice, state, paymentsLoaded = true) => paymentsLoaded && canTakePayments(invoice) && state?.balance > 0;

/**
 * Delete a draft. Checked again here, against the saved record, so a sent
 * invoice is never deleted, whatever the menu showed.
 */
export async function deleteDraftInvoice(invoiceId, { allowTemplate = false } = {}) {
  const current = await db.entities.Invoice.get(invoiceId);
  if (!current) throw new Error("This invoice was not found. It may have been deleted already.");
  const template = Boolean(current.is_template);
  if (template ? !allowTemplate : !canDeleteInvoice(current)) {
    throw new Error("Only drafts can be deleted. A sent invoice keeps its number: cancel it instead.");
  }
  await db.entities.Invoice.delete(invoiceId);
  return current;
}

/** The text of the delete confirmation: names the invoice, client and amount. */
export function deleteDraftConfirmation(invoice, clientName) {
  const amount = formatCurrency(Number(invoice?.total_amount) || 0, recordCurrency(invoice || {}));
  return {
    title: `Delete the draft${isProforma(invoice) ? " proforma" : " invoice"}${clientName ? ` for ${clientName}` : ""} (${amount})?`,
    description: "It is removed for good. It has no number yet, so nothing else changes.",
    confirmLabel: "Delete draft",
    destructive: true,
  };
}

/** A short WhatsApp message about an invoice. It is only text: nothing is sent. */
export function invoiceWhatsappMessage(invoice, state, rawClientName = "") {
  // Names saved before trimming may still carry spaces at the start or end.
  const clientName = String(rawClientName || "").trim();
  const currency = recordCurrency(invoice || {});
  const money = (value) => formatCurrency(value, currency);
  const received = state?.legacyPaid ? state.payable : state?.received || 0;
  const lines = [
    `Hi${clientName ? ` ${clientName}` : ""},`,
    `Invoice ${displayNumber(invoice)}`,
    `Total: ${money(state?.payable ?? (Number(invoice?.total_amount) || 0))}`,
    `Received: ${money(received)}${state?.tds ? ` (+ TDS ${money(state.tds)})` : ""}`,
    `Balance: ${money(state?.balance ?? 0)}`,
  ];
  if (invoice?.due_date && state?.balance > 0) lines.push(`Due date: ${formatDate(invoice.due_date)}`);
  lines.push("Thank you!");
  return lines.join("\n");
}
