// Invoices: totals and rounding, types, numbering, templates and amount in words.
//
// Invoices are admin-only records (entity "Invoice"). Templates are Invoice records
// with is_template: true, the same method as proposal templates, so the same
// admin-only rule covers them. isRealInvoice() keeps them out of every list and total.
//
// Stored on an invoice (older ones may have only some of these):
//   invoice_type     "invoice" (default) or "proforma"
//   invoice_number   "" on drafts; given on the first Mark as sent
//   items            [{ description, unit, hsn_sac, quantity, rate, amount }]
//   discount_percent, tax_enabled, tax_type, tax_rate, place_of_supply, client_tax_id
//   subtotal, discount_amount, taxable_amount, taxes [{ label, rate, amount }],
//   tax_amount, total_amount, advance_paid, balance_due
// Older invoices have only items and total_amount: they keep that total.
import { supabase } from "@/lib/supabaseClient";
import { addDaysISO, todayISO } from "@/lib/format";

export const INVOICE_TYPES = [
  { value: "invoice", label: "Invoice" },
  { value: "proforma", label: "Proforma invoice" },
];
export const INVOICE_STATUSES = ["draft", "sent", "viewed", "paid", "overdue", "cancelled"];
/** Statuses after Mark as sent: the number, client, items and tax are locked. */
export const SENT_STATUSES = ["sent", "viewed", "paid", "overdue", "cancelled"];
export const TAX_TYPES = [
  { value: "cgst_sgst", label: "CGST + SGST (same state)" },
  { value: "igst", label: "IGST (another state)" },
  { value: "vat", label: "VAT (UAE)" },
];
export const DEFAULT_DUE_DAYS = 7;
export const DEFAULT_PREFIXES = { invoice: "INV", proforma: "PI" };
export const MAX_NUMBER_LENGTH = 16;
export const PREFIX_PATTERN = /^[A-Z0-9]{1,3}$/;

export const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const percent = (value) => Math.min(100, Math.max(0, number(value)));

export const isRealInvoice = (record) => Boolean(record) && !record.is_template;
export const isProforma = (record) => record?.invoice_type === "proforma";
/** Proformas and templates never count as income or in totals. */
export const countsInTotals = (record) => isRealInvoice(record) && !isProforma(record);
export const isLocked = (record) => SENT_STATUSES.includes(record?.status) && isRealInvoice(record);
/** Whether the invoice has the full totals stored (made with the invoice page). */
const hasStoredBreakdown = (record) => record?.subtotal != null && record?.balance_due != null;

/** "Draft" until an invoice is numbered. */
export function displayNumber(record) {
  return record?.invoice_number || (record?.is_template ? "Template" : "Draft");
}

/** [financial year, number] from "INV/2026-27/0012", or [0, trailing number] for older numbers. */
function numberParts(record) {
  const text = String(record?.invoice_number || "");
  const match = text.match(/(\d{4})-\d{2}\/(\d+)$/);
  if (match) return [Number(match[1]), Number(match[2])];
  const tail = text.match(/(\d+)\D*$/);
  return [0, tail ? Number(tail[1]) : 0];
}

/**
 * The Invoices list order: drafts (no number yet) on top, newest first; then by
 * number, newest first (later financial year, then higher number).
 */
export function compareInvoicesForList(a, b) {
  const aDraft = !a?.invoice_number;
  const bDraft = !b?.invoice_number;
  if (aDraft !== bDraft) return aDraft ? -1 : 1;
  if (!aDraft) {
    const [aYear, aNumber] = numberParts(a);
    const [bYear, bNumber] = numberParts(b);
    if (aYear !== bYear) return bYear - aYear;
    if (aNumber !== bNumber) return bNumber - aNumber;
  }
  return String(b?.created_date || "").localeCompare(String(a?.created_date || ""));
}

/** "TAX INVOICE" only when tax is on; "PROFORMA INVOICE" for proformas. */
export function invoiceTitle(record) {
  if (isProforma(record)) return "PROFORMA INVOICE";
  return record?.tax_enabled ? "TAX INVOICE" : "INVOICE";
}

export function makeInvoiceItem(item = {}) {
  return {
    description: item.description ?? "",
    unit: item.unit ?? "",
    hsn_sac: item.hsn_sac ?? "",
    quantity: item.quantity ?? 1,
    rate: item.rate ?? 0,
    // The time entries this line bills (see invoicedTime.js).
    ...(Array.isArray(item.time_log_ids) && item.time_log_ids.length ? { time_log_ids: item.time_log_ids } : {}),
  };
}

/**
 * Every figure on the invoice. Each line, the discount and each tax part is
 * rounded to 2 decimals, and the total adds the rounded parts, so the parts
 * shown always add up to the total shown.
 */
export function invoiceTotals({
  items = [], discount_percent, tax_enabled, tax_type, tax_rate, advance_paid,
} = {}) {
  const lines = items.map((item) => ({ ...item, amount: round2(number(item.quantity) * number(item.rate)) }));
  const subtotal = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const discount = round2(subtotal * percent(discount_percent) / 100);
  const taxable = round2(subtotal - discount);
  const rate = tax_enabled ? percent(tax_rate) : 0;
  let taxes = [];
  if (tax_enabled && rate > 0) {
    if (tax_type === "cgst_sgst") {
      const half = round2(taxable * rate / 2 / 100);
      taxes = [{ label: "CGST", rate: rate / 2, amount: half }, { label: "SGST", rate: rate / 2, amount: half }];
    } else if (tax_type === "igst") {
      taxes = [{ label: "IGST", rate, amount: round2(taxable * rate / 100) }];
    } else if (tax_type === "vat") {
      taxes = [{ label: "VAT", rate, amount: round2(taxable * rate / 100) }];
    }
  }
  const tax = round2(taxes.reduce((sum, part) => sum + part.amount, 0));
  const total = round2(taxable + tax);
  const advance = Math.min(total, round2(Math.max(0, number(advance_paid))));
  return { lines, subtotal, discount, taxable, taxes, tax, total, advance, balance: round2(total - advance) };
}

/**
 * The figures to show for a saved invoice: its stored ones, never recalculated,
 * so an older invoice opens with the same total it always had.
 */
export function storedTotals(record = {}) {
  if (hasStoredBreakdown(record)) {
    return {
      lines: (record.items || []).map((item) => ({ ...makeInvoiceItem(item), amount: number(item.amount) })),
      subtotal: number(record.subtotal),
      discount: number(record.discount_amount),
      taxable: number(record.taxable_amount ?? record.subtotal),
      taxes: Array.isArray(record.taxes) ? record.taxes : [],
      tax: number(record.tax_amount),
      total: number(record.total_amount),
      advance: number(record.advance_paid),
      balance: number(record.balance_due),
    };
  }
  const total = number(record.total_amount);
  const lines = (record.items?.length ? record.items : [{ description: record.notes || "", quantity: 1, rate: total, amount: total }])
    .map((item) => ({ ...makeInvoiceItem(item), amount: item.amount != null ? number(item.amount) : round2(number(item.quantity ?? 1) * number(item.rate)) }));
  return { lines, subtotal: total, discount: 0, taxable: total, taxes: [], tax: 0, total, advance: 0, balance: total };
}

/** The amount still owed on an invoice (older ones: the total). */
export function balanceDue(record) {
  return storedTotals(record).balance;
}

/**
 * What a paid invoice adds to income: the balance collected through it (an
 * advance was counted where it was received), and the tax inside that amount.
 * @returns {{ gross: number, tax: number, share: number }} share is gross/total.
 */
export function incomePart(record) {
  const totals = storedTotals(record);
  if (!(totals.total > 0)) return { gross: 0, tax: 0, share: 0 };
  const share = totals.balance / totals.total;
  return { gross: totals.balance, tax: round2(totals.tax * share), share };
}

/** Tax as a fraction of the invoice total (0 for older invoices and when tax is off). */
export function taxFraction(record) {
  const totals = storedTotals(record);
  return totals.total > 0 ? totals.tax / totals.total : 0;
}

/** Financial year label ("2026-27") of a "yyyy-MM-dd" date: April to March. */
export function financialYear(date = todayISO()) {
  const [year, month] = String(date).split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** A prefix as the database accepts it, or the default for the series. */
export function cleanPrefix(prefix, series = "invoice") {
  const value = String(prefix || "").trim().toUpperCase();
  return PREFIX_PATTERN.test(value) ? value : DEFAULT_PREFIXES[series];
}

/** What the first number in a series would look like ("INV/2026-27/0001"). */
export function sampleNumber(prefix, date = todayISO()) {
  return `${prefix}/${financialYear(date)}/0001`;
}

export class NumberingNotReadyError extends Error {
  constructor() {
    super("Invoice numbers are not set up in the database yet. Run the database update (migration 20270106000000_invoice_numbers.sql), then mark it as sent again. The invoice is still saved as a draft.");
    this.name = "NumberingNotReadyError";
  }
}

/** The next number from the database. Throws NumberingNotReadyError before the migration runs. */
export async function nextInvoiceNumber({ series = "invoice", prefix, issueDate }, client = supabase) {
  if (!client?.rpc) throw new NumberingNotReadyError();
  const { data, error } = await client.rpc("next_invoice_number", {
    series,
    prefix: cleanPrefix(prefix, series),
    issue_date: issueDate || todayISO(),
  });
  if (error) {
    if (error.code === "PGRST202") throw new NumberingNotReadyError();
    throw error;
  }
  if (!data) throw new NumberingNotReadyError();
  return data;
}

export const isNumberTaken = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");

/** The due date: the issue date plus the due days. */
export function dueDateFor(issueDate, dueDays) {
  if (!issueDate || dueDays === "" || dueDays == null || !(Number(dueDays) >= 0)) return "";
  return addDaysISO(issueDate, Math.round(Number(dueDays)));
}

// --- Templates -------------------------------------------------------------

/** What a template keeps: never the client, number, dates or paid status. */
export const TEMPLATE_KEYS = ["invoice_type", "purpose", "items", "due_days", "advance_percent", "discount_percent", "tax_enabled", "tax_type", "tax_rate", "notes", "terms", "payment_schedule"];

const daysFrom = (from, to) => {
  const utc = (date) => {
    const [year, month, day] = String(date).slice(0, 10).split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.max(0, Math.round((utc(to) - utc(from)) / 86400000));
};

export function templateFields(source = {}) {
  return {
    invoice_type: source.invoice_type || "invoice",
    purpose: source.purpose || "",
    items: (source.items || []).map((item) => {
      const { description, unit, hsn_sac, quantity, rate } = makeInvoiceItem(item);
      return { description, unit, hsn_sac, quantity: number(quantity), rate: number(rate) };
    }),
    due_days: source.due_days === "" || source.due_days == null ? null : Number(source.due_days),
    advance_percent: source.advance_percent === "" || source.advance_percent == null ? null : Number(source.advance_percent),
    discount_percent: source.discount_percent === "" || source.discount_percent == null ? null : Number(source.discount_percent),
    tax_enabled: Boolean(source.tax_enabled),
    tax_type: source.tax_enabled ? source.tax_type || "" : "",
    tax_rate: source.tax_enabled && source.tax_rate !== "" && source.tax_rate != null ? Number(source.tax_rate) : null,
    notes: source.notes || "",
    terms: source.terms || "",
    // A schedule keeps percentages or amounts and "days after the issue date", never dates.
    payment_schedule: (Array.isArray(source.payment_schedule) ? source.payment_schedule : []).map((part) => ({
      label: part.label || "",
      percent: part.percent ?? null,
      amount: part.amount ?? null,
      due_days: part.due_days ?? (part.due_date && source.issue_date ? daysFrom(source.issue_date, part.due_date) : null),
    })),
  };
}

/** Built-in starting points. Rates are 0, so you enter your own prices. */
export const STARTER_TEMPLATES = [
  {
    id: "starter-design",
    name: "Design and branding",
    purpose: "Design and branding",
    due_days: 7,
    advance_percent: 50,
    items: [
      { description: "Logo design", unit: "design", quantity: 1, rate: 0 },
      { description: "Brand guidelines", unit: "document", quantity: 1, rate: 0 },
      { description: "Stationery design (business card, letterhead, envelope)", unit: "set", quantity: 1, rate: 0 },
    ],
  },
  {
    id: "starter-social",
    name: "Monthly social media",
    purpose: "Monthly social media",
    due_days: 7,
    advance_percent: null,
    items: [
      { description: "Social media management", unit: "month", quantity: 1, rate: 0 },
      { description: "Post designs", unit: "post", quantity: 12, rate: 0 },
      { description: "Reels editing", unit: "reel", quantity: 4, rate: 0 },
    ],
  },
  {
    id: "starter-website",
    name: "Website",
    purpose: "Website",
    due_days: 7,
    advance_percent: 50,
    items: [
      { description: "Website design and development", unit: "project", quantity: 1, rate: 0 },
      { description: "Domain and hosting (1 year)", unit: "year", quantity: 1, rate: 0 },
      { description: "Content upload", unit: "page", quantity: 5, rate: 0 },
    ],
  },
  {
    id: "starter-blank",
    name: "Blank",
    purpose: "",
    due_days: DEFAULT_DUE_DAYS,
    advance_percent: null,
    items: [{ description: "", unit: "", quantity: 1, rate: 0 }],
  },
].map((template) => ({ ...templateFields(template), id: template.id, name: template.name, starter: true }));

/** Whether replacing the items would lose anything typed. */
export function hasTypedItems(items = []) {
  return items.some((item) => String(item.description || "").trim() || number(item.rate) > 0 || String(item.hsn_sac || "").trim());
}

// --- Amount in words --------------------------------------------------------

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n) {
  if (n < 20) return ONES[n];
  return [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join(" ");
}

function belowThousand(n) {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

/** Indian grouping: thousand, lakh, crore. */
function indianWords(n) {
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor(n / 100000) % 100;
  const thousand = Math.floor(n / 1000) % 100;
  const rest = n % 1000;
  return [
    crore ? `${indianWords(crore)} Crore` : "",
    lakh ? `${belowHundred(lakh)} Lakh` : "",
    thousand ? `${belowHundred(thousand)} Thousand` : "",
    rest ? belowThousand(rest) : "",
  ].filter(Boolean).join(" ");
}

/** International grouping: thousand, million, billion. */
function internationalWords(n) {
  if (n === 0) return "Zero";
  const groups = [[1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]];
  const parts = [];
  let left = n;
  for (const [size, name] of groups) {
    const count = Math.floor(left / size);
    if (count) { parts.push(`${belowThousand(count)} ${name}`); left %= size; }
  }
  if (left) parts.push(belowThousand(left));
  return parts.join(" ");
}

const CURRENCY_WORDS = {
  INR: ["Rupees", "Paise", true],
  AED: ["UAE Dirhams", "Fils", false],
  USD: ["US Dollars", "Cents", false],
  EUR: ["Euros", "Cents", false],
  GBP: ["Pounds Sterling", "Pence", false],
  SAR: ["Saudi Riyals", "Halalas", false],
};

/** "Rupees One Lakh Twenty Thousand and Fifty Paise Only". */
export function amountInWords(amount, currency = "INR") {
  const cents = Math.round(Math.abs(number(amount)) * 100);
  const whole = Math.floor(cents / 100);
  const fraction = cents % 100;
  const [major, minor, indian] = CURRENCY_WORDS[currency] || [currency, "", false];
  const words = indian ? indianWords : internationalWords;
  const main = `${major} ${words(whole)}`;
  if (!fraction) return `${main} Only`;
  return minor ? `${main} and ${belowHundred(fraction)} ${minor} Only` : `${main} and ${String(fraction).padStart(2, "0")}/100 Only`;
}
