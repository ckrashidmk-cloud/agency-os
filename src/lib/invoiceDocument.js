// What an invoice shows, in order. The live preview and the PDF are both drawn
// from this, so they always match. Amounts are numbers; each renderer formats them.
// No internal status is shown: a draft gets only a light DRAFT watermark.
import { bankLines } from "@/lib/bankDetails";
import { recordCurrency } from "@/lib/money";
import { amountInWords, displayNumber, invoiceTitle, isProforma, round2 } from "@/lib/invoices";
import { scheduleParts } from "@/lib/payments";

// The stored total fields scheduleParts() reads, from on-screen totals.
const scheduleTotals = (totals) => ({ subtotal: totals.subtotal, total_amount: totals.total, balance_due: totals.balance, advance_paid: totals.advance, tax_amount: totals.tax });

const settingsWindow = typeof window === "undefined" ? undefined : window;
const currentSettings = () => settingsWindow?.__AGENCY_OS_SETTINGS__ || {};

/** Agency details from workspace settings. The legal name, when set, is used. */
export function agencyDetails(settings = currentSettings()) {
  return {
    name: settings.legal_name?.trim() || settings.workspace_name?.trim() || "Agency OS",
    address: settings.business_address?.trim() || "",
    email: settings.agency_email?.trim() || "",
    phone: settings.agency_phone?.trim() || "",
    website: settings.website?.trim() || "",
    gstin: settings.gstin?.trim() || "",
    uaeTrn: settings.uae_trn?.trim() || "",
    logoUrl: settings.logo_url || "",
  };
}

/**
 * The tax numbers and bank details a document in this currency shows, leaving out
 * empty ones: INR shows the GSTIN and India bank; AED the TRN and UAE bank; any
 * other currency shows whichever are filled in.
 */
export function documentDetailsFor(currency, agency, bank) {
  const india = bankLines(bank, "india");
  const uae = bankLines(bank, "uae");
  const gstin = agency.gstin ? [{ label: "GSTIN", value: agency.gstin }] : [];
  const trn = agency.uaeTrn ? [{ label: "TRN", value: agency.uaeTrn }] : [];
  const indiaBank = india.length ? [{ title: "Bank details (India)", lines: india }] : [];
  const uaeBank = uae.length ? [{ title: "Bank details (UAE)", lines: uae }] : [];
  if (currency === "INR") return { taxIds: gstin, banks: indiaBank };
  if (currency === "AED") return { taxIds: trn, banks: uaeBank };
  return { taxIds: [...gstin, ...trn], banks: [...indiaBank, ...uaeBank] };
}

/** The client as printed: the invoice's own copy once sent, else the client record. */
export function billedClient(invoice = {}, client = null) {
  const snapshot = invoice.client_snapshot;
  if (snapshot && (snapshot.name || snapshot.address)) return snapshot;
  return {
    name: client?.company_name || client?.name || "",
    contact: client?.contact_person || "",
    email: client?.email || "",
    address: client?.billing_address || "",
    tax_id: client?.tax_id || "",
  };
}

/**
 * @param {object} invoice  Saved or on-screen invoice data, with totals (see storedTotals/invoiceTotals).
 * @param {object} totals   { lines, subtotal, discount, taxable, taxes, tax, total, advance, balance }
 */
export function invoiceDocument(invoice, totals, { client = null, agency = agencyDetails(), bank = null, payments = null } = {}) {
  const currency = recordCurrency(invoice);
  const { taxIds, banks } = documentDetailsFor(currency, agency, bank);
  const taxOn = Boolean(invoice.tax_enabled);
  const buyer = billedClient(invoice, client);
  const clientTaxId = invoice.client_tax_id ?? buyer.tax_id ?? "";
  const taxLabel = currency === "AED" || invoice.tax_type === "vat" ? "TRN" : "GSTIN";

  const rows = [{ label: "Subtotal", amount: totals.subtotal }];
  if (totals.discount > 0) rows.push({ label: `Discount (${Number(invoice.discount_percent) || 0}%)`, amount: -totals.discount });
  if (taxOn) {
    if (totals.discount > 0) rows.push({ label: "Taxable amount", amount: totals.taxable });
    totals.taxes.forEach((part) => rows.push({ label: `${part.label} @ ${part.rate}%`, amount: part.amount }));
  }
  rows.push({ label: "Total", amount: totals.total, strong: true });
  if (totals.advance > 0) rows.push({ label: "Advance paid", amount: -totals.advance });
  // Payments recorded against it: cash received and TDS shown apart.
  const received = round2(Number(payments?.received) || 0);
  const tds = round2(Number(payments?.tds) || 0);
  if (received > 0) rows.push({ label: "Received", amount: -received });
  if (tds > 0) rows.push({ label: "TDS deducted", amount: -tds });
  if (totals.advance > 0 || received > 0 || tds > 0) {
    rows.push({ label: "Balance due", amount: Math.max(0, round2(totals.balance - received - tds)), strong: true });
  }
  const schedule = scheduleParts({ ...invoice, ...scheduleTotals(totals) }).map((part) => ({ label: part.label, amount: part.amount, due_date: part.due_date || "", percent: part.percent }));

  const meta = [
    { label: isProforma(invoice) ? "Proforma no." : "Invoice no.", value: displayNumber(invoice) },
    { label: "Issue date", value: invoice.issue_date || "", date: true },
  ];
  if (invoice.due_date) meta.push({ label: "Due date", value: invoice.due_date, date: true });
  if (taxOn && invoice.place_of_supply) meta.push({ label: "Place of supply", value: invoice.place_of_supply });

  return {
    title: invoiceTitle(invoice),
    currency,
    watermark: (invoice.status || "draft") === "draft" ? "DRAFT" : "",
    meta,
    seller: {
      name: agency.name,
      lines: [agency.address, agency.email, agency.phone, agency.website].filter(Boolean),
      // Tax numbers print on tax invoices, and on any invoice when filled in.
      taxIds,
    },
    buyer: {
      name: buyer.name || "",
      lines: [buyer.contact, buyer.address, buyer.email].filter(Boolean),
      taxId: clientTaxId ? { label: taxLabel, value: clientTaxId } : null,
    },
    showHsn: taxOn && totals.lines.some((line) => String(line.hsn_sac || "").trim()),
    lines: totals.lines.map((line) => ({
      description: String(line.description || ""),
      hsn: String(line.hsn_sac || ""),
      quantity: Number(line.quantity) || 0,
      unit: String(line.unit || ""),
      rate: Number(line.rate) || 0,
      amount: Number(line.amount) || 0,
    })),
    rows,
    amountWords: amountInWords(totals.advance > 0 ? totals.balance : totals.total, currency),
    notes: String(invoice.notes || "").trim(),
    terms: String(invoice.terms || "").trim(),
    schedule,
    paymentTerms: !schedule.length && Number(invoice.advance_percent) > 0 && !(totals.advance > 0)
      ? `${Number(invoice.advance_percent)}% advance payable before work starts.`
      : "",
    banks,
    signature: `For ${agency.name}`,
  };
}
