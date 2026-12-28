// Client statements: opening balance, invoices, payments, TDS and closing
// balance for a date range, one statement per currency.
//
// Counted: invoices that were sent (not drafts, proformas, templates or
// cancelled ones), issued on or before the end date; and their payments (Income
// records linked by invoice_id) dated on or before the end date. An invoice marked
// paid before payments existed is paid on its paid date, as everywhere else.
//
// closing = opening + invoices - payments - TDS - marked paid
//         = the sum of the open invoice balances on the end date (tested).
import { formatCurrency, formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { countsInTotals, displayNumber, round2, storedTotals } from "@/lib/invoices";
import { paymentsFor } from "@/lib/payments";

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const day = (value) => String(value || "").slice(0, 10);
const dayNumber = (iso) => {
  const [y, m, d] = day(iso).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};

export const AGEING_BUCKETS = [
  { key: "current", label: "Not yet due" },
  { key: "d1_30", label: "1–30 days overdue" },
  { key: "d31_60", label: "31–60 days overdue" },
  { key: "over60", label: "Over 60 days overdue" },
];

/** The invoices a statement counts. */
export function statementInvoices(invoices = [], clientId) {
  return invoices.filter((invoice) => invoice?.client_id === clientId
    && countsInTotals(invoice)
    && !["draft", "cancelled", "", undefined, null].includes(invoice.status));
}

const invoiceDate = (invoice) => day(invoice.issue_date || invoice.sent_date || invoice.created_date);

/** Credits on one invoice: payments, TDS, and "marked paid" for an older invoice paid without payments. */
function creditsFor(invoice, incomeEntries) {
  const payable = round2(storedTotals(invoice).balance);
  const credits = [];
  for (const payment of paymentsFor(invoice, incomeEntries)) {
    const date = day(payment.date_received || payment.created_date);
    const ref = payment.receipt_number || payment.reference || "";
    if (number(payment.amount) > 0) credits.push({ date, kind: "payment", amount: round2(number(payment.amount)), ref, payment });
    if (number(payment.tds_amount) > 0) credits.push({ date, kind: "tds", amount: round2(number(payment.tds_amount)), ref, payment });
  }
  if (invoice.status === "paid" && !invoice.paid_by_payments) {
    const credited = round2(credits.reduce((sum, credit) => sum + credit.amount, 0));
    const rest = round2(payable - credited);
    if (rest > 0) credits.push({ date: day(invoice.paid_date || invoice.updated_date || invoiceDate(invoice)), kind: "marked_paid", amount: rest, ref: "" });
  }
  return { payable, credits };
}

/**
 * The statements for one client, one per currency.
 * @returns {Array<{ currency, opening, rows, totals: { invoiced, paid, tds, markedPaid }, closing, open, ageing, overdue }>}
 *   rows: [{ date, kind: "invoice"|"payment"|"tds"|"marked_paid", label, ref, debit, credit, balance }]
 *   open: [{ invoice, number, due_date, balance, days_overdue, bucket }] on the end date
 */
export function buildStatements({ clientId, invoices = [], incomeEntries = [], from, to }) {
  const byCurrency = new Map();
  for (const invoice of statementInvoices(invoices, clientId)) {
    const issued = invoiceDate(invoice);
    if (!issued || issued > to) continue;
    const currency = recordCurrency(invoice);
    if (!byCurrency.has(currency)) byCurrency.set(currency, []);
    byCurrency.get(currency).push(invoice);
  }

  return [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, list]) => {
    let opening = 0;
    const entries = [];
    const open = [];
    const totals = { invoiced: 0, paid: 0, tds: 0, markedPaid: 0 };
    for (const invoice of list) {
      const issued = invoiceDate(invoice);
      const { payable, credits } = creditsFor(invoice, incomeEntries);
      if (issued < from) opening += payable;
      else {
        entries.push({ date: issued, kind: "invoice", label: `Invoice ${displayNumber(invoice)}`, ref: displayNumber(invoice), debit: payable, credit: 0 });
        totals.invoiced += payable;
      }
      let creditedToEnd = 0;
      for (const credit of credits) {
        if (credit.date > to) continue;
        creditedToEnd += credit.amount;
        if (credit.date < from) { opening -= credit.amount; continue; }
        const label = credit.kind === "payment" ? `Payment for ${displayNumber(invoice)}`
          : credit.kind === "tds" ? `TDS deducted on ${displayNumber(invoice)}`
            : `${displayNumber(invoice)} marked paid`;
        entries.push({ date: credit.date, kind: credit.kind, label, ref: credit.ref, debit: 0, credit: credit.amount });
        if (credit.kind === "payment") totals.paid += credit.amount;
        else if (credit.kind === "tds") totals.tds += credit.amount;
        else totals.markedPaid += credit.amount;
      }
      const balance = round2(payable - creditedToEnd);
      if (balance > 0.004) {
        const due = day(invoice.due_date);
        const daysOverdue = due ? Math.max(0, dayNumber(to) - dayNumber(due)) : 0;
        const bucket = daysOverdue <= 0 ? "current" : daysOverdue <= 30 ? "d1_30" : daysOverdue <= 60 ? "d31_60" : "over60";
        open.push({ invoice, number: displayNumber(invoice), due_date: due, balance, days_overdue: daysOverdue, bucket });
      }
    }
    opening = round2(opening);
    // Invoices before payments on the same day; then by date.
    const order = { invoice: 0, payment: 1, tds: 2, marked_paid: 3 };
    entries.sort((a, b) => (a.date === b.date ? order[a.kind] - order[b.kind] : a.date.localeCompare(b.date)));
    let running = opening;
    const rows = entries.map((entry) => {
      running = round2(running + entry.debit - entry.credit);
      return { ...entry, balance: running };
    });
    Object.keys(totals).forEach((key) => { totals[key] = round2(totals[key]); });
    const closing = round2(opening + totals.invoiced - totals.paid - totals.tds - totals.markedPaid);
    const ageing = Object.fromEntries(AGEING_BUCKETS.map(({ key }) => [key, round2(open.filter((item) => item.bucket === key).reduce((sum, item) => sum + item.balance, 0))]));
    const overdue = round2(ageing.d1_30 + ageing.d31_60 + ageing.over60);
    open.sort((a, b) => (a.due_date || "").localeCompare(b.due_date || ""));
    return { currency, opening, rows, totals, closing, open, ageing, overdue };
  });
}

/** A short message to paste into WhatsApp. */
export function whatsappMessage(statement, { clientName: rawClient = "", agencyName: rawAgency = "", from, to }) {
  // Names saved before trimming may still carry spaces at the start or end.
  const clientName = String(rawClient || "").trim();
  const agencyName = String(rawAgency || "").trim();
  const money = (value) => formatCurrency(value, statement.currency);
  const lines = [
    `Hi${clientName ? ` ${clientName}` : ""},`,
    `Your statement from ${formatDate(from)} to ${formatDate(to)}:`,
    `Balance due: ${money(statement.closing)}${statement.overdue > 0 ? ` (${money(statement.overdue)} overdue)` : ""}`,
  ];
  if (statement.open.length) {
    lines.push("Open invoices:");
    statement.open.slice(0, 10).forEach((item) => {
      lines.push(`• ${item.number}: ${money(item.balance)}${item.due_date ? `, due ${formatDate(item.due_date)}` : ""}`);
    });
    if (statement.open.length > 10) lines.push(`• and ${statement.open.length - 10} more`);
  } else {
    lines.push("Nothing is due. Thank you!");
  }
  if (agencyName) lines.push("", `Thank you, ${agencyName}`);
  return lines.join("\n");
}
