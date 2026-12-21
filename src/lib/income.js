// Logged income entries (agency_records entity "Income") and how they combine with paid invoices.

export const INCOME_SOURCES = [
  { value: "invoice_payment", label: "Invoice payment" },
  { value: "advance", label: "Advance" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

export function incomeSourceLabel(value) {
  return INCOME_SOURCES.find((source) => source.value === value)?.label || "Other";
}

// YYYY-MM-DD in the browser's own time zone, not UTC.
export function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// The latest date an entry may have: tomorrow.
export function maxIncomeDate(now = new Date()) {
  return localDateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

// Returns an error message for the first invalid field, or "" when the form can be saved.
export function validateIncome(form, now = new Date()) {
  const amount = Number(form.amount);
  if (form.amount === "" || form.amount == null || !Number.isFinite(amount) || amount <= 0) return "Enter an amount greater than 0.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date_received || "")) return "Choose the date the income was received.";
  if (form.date_received > maxIncomeDate(now)) return "The date cannot be more than 1 day in the future.";
  if (!INCOME_SOURCES.some((source) => source.value === form.source)) return "Choose a source.";
  return "";
}

// Adds paid invoices and logged income to each month's "income".
// An invoice linked from any income entry is not counted, so it is never counted twice.
export function addIncomeToMonths(months, paidInvoices, incomeEntries) {
  const linkedInvoiceIds = new Set(incomeEntries.map((entry) => entry.invoice_id).filter(Boolean));
  const addTo = (date, amount) => {
    const month = date && months.find((item) => item.key === String(date).slice(0, 7));
    if (month) month.income += Number(amount) || 0;
  };
  paidInvoices.forEach((invoice) => {
    if (!linkedInvoiceIds.has(invoice.id)) addTo(invoice.paid_date, invoice.total_amount);
  });
  incomeEntries.forEach((entry) => addTo(entry.date_received, entry.amount));
  return months;
}
