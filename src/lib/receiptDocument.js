// What a payment receipt shows, shared by its PDF and tests.
import { agencyDetails, billedClient, documentDetailsFor } from "@/lib/invoiceDocument";
import { recordCurrency } from "@/lib/money";
import { amountInWords, displayNumber } from "@/lib/invoices";
import { paymentMethodLabel, paymentTypeLabel, receiptFigures } from "@/lib/payments";

/**
 * @param {object} payment  The Income record.
 * @param {object} invoice  The invoice it was paid against.
 * @param {object} state    invoicePaymentState(invoice, incomeEntries).
 */
export function receiptDocument(payment, invoice, state, { client = null, agency = agencyDetails() } = {}) {
  const currency = recordCurrency(invoice);
  const figures = receiptFigures(payment, state);
  const buyer = billedClient(invoice, client);
  const { taxIds } = documentDetailsFor(currency, agency, null);
  const rows = [{ label: "Amount received", amount: figures.cash, strong: !figures.tds }];
  if (figures.tds > 0) {
    rows.push({ label: "TDS deducted by client", amount: figures.tds });
    rows.push({ label: "Total credited", amount: figures.credited, strong: true });
  }
  const details = [
    { label: "Payment", value: paymentTypeLabel(payment.payment_type) },
    payment.method && { label: "Method", value: paymentMethodLabel(payment.method) },
    payment.reference && { label: "Reference", value: payment.reference },
    payment.base_amount && currency !== payment.base_currency && payment.base_currency
      ? { label: `Received in ${payment.base_currency}`, value: String(payment.base_amount), money: payment.base_currency }
      : null,
  ].filter(Boolean);
  return {
    title: "PAYMENT RECEIPT",
    currency,
    meta: [
      { label: "Receipt no.", value: payment.receipt_number || "Not numbered" },
      { label: "Date", value: payment.date_received || "", date: true },
    ],
    seller: { name: agency.name, lines: [agency.address, agency.email, agency.phone].filter(Boolean), taxIds },
    buyer: { name: buyer.name || "", lines: [buyer.contact, buyer.address].filter(Boolean) },
    rows,
    amountWords: amountInWords(figures.cash, currency),
    details,
    invoice: [
      { label: "Invoice no.", value: displayNumber(invoice) },
      { label: "Invoice total", amount: state.payable },
      { label: "Received to date", amount: figures.receivedToDate },
      ...(figures.tdsToDate > 0 ? [{ label: "TDS deducted to date", amount: figures.tdsToDate }] : []),
      { label: "Balance after this payment", amount: figures.balanceAfter, strong: true },
    ],
    note: String(payment.note || "").trim(),
    signature: `For ${agency.name}`,
  };
}
