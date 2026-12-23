// Invoice PDFs. jsPDF's built-in fonts only print Latin-1 characters, so symbols
// such as ₹ go missing. PDFs therefore show amounts with the currency code,
// for example "INR 10,000.00", and use Latin digits and plain spaces throughout.
import { jsPDF } from "jspdf";
import { formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";

const settingsWindow = typeof window === "undefined" ? undefined : window;
const currentSettings = () => settingsWindow?.__AGENCY_OS_SETTINGS__ || {};

/** "INR 1,00,000.00" / "AED 10,000.00": safe for jsPDF's built-in fonts. */
export function pdfAmount(amount, currency) {
  const value = amount == null || Number.isNaN(Number(amount)) ? 0 : Number(amount);
  const code = currency || currentSettings().default_currency || "INR";
  const locale = currentSettings().default_language || (code === "INR" ? "en-IN" : "en-US");
  let number;
  try {
    number = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, numberingSystem: "latn" }).format(value);
  } catch {
    number = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  }
  // Some locales group digits with narrow or non-breaking spaces, which the fonts cannot print.
  return `${code} ${number.replace(/[\u00a0\u202f\u2009]/g, " ")}`;
}

/** Agency details for the PDF header, from workspace settings. */
export function agencyDetails(settings = currentSettings()) {
  return {
    name: settings.workspace_name?.trim() || "Agency OS",
    email: settings.agency_email?.trim() || "",
    phone: settings.agency_phone?.trim() || "",
  };
}

/** Build the invoice PDF. Returns the jsPDF document (the caller saves it). */
export function buildInvoicePdf(invoice, client, agency = agencyDetails()) {
  const currency = recordCurrency(invoice);
  const doc = new jsPDF();
  let y = 20;

  // Agency, top left; "INVOICE" and its details, top right.
  doc.setFontSize(14); doc.text(agency.name, 20, y);
  doc.setFontSize(10);
  let agencyY = y;
  if (agency.email) doc.text(agency.email, 20, (agencyY += 6));
  if (agency.phone) doc.text(agency.phone, 20, (agencyY += 5));

  doc.setFontSize(20); doc.text("INVOICE", 190, y, { align: "right" });
  doc.setFontSize(10);
  let metaY = y;
  doc.text(String(invoice.invoice_number || ""), 190, (metaY += 8), { align: "right" });
  doc.text(`Issue date: ${formatDate(invoice.issue_date || invoice.created_date)}`, 190, (metaY += 6), { align: "right" });
  doc.text(`Due date: ${formatDate(invoice.due_date)}`, 190, (metaY += 6), { align: "right" });
  doc.text(`Status: ${(invoice.status || "").toUpperCase()}`, 190, (metaY += 6), { align: "right" });
  y = Math.max(agencyY, metaY) + 10;

  doc.setFontSize(12); doc.text("Bill To:", 20, y);
  doc.setFontSize(10);
  doc.text(client?.company_name || client?.name || "No client selected", 20, (y += 6));
  if (client?.contact_person) doc.text(client.contact_person, 20, (y += 5));
  if (client?.email) doc.text(client.email, 20, (y += 5));
  y += 10;

  doc.setFontSize(11);
  doc.text("Description", 20, y); doc.text("Qty", 115, y); doc.text("Rate", 150, y, { align: "right" }); doc.text("Amount", 190, y, { align: "right" });
  y += 4;
  doc.setLineWidth(0.5); doc.line(20, y, 190, y); y += 6;
  doc.setFontSize(10);
  (invoice.items || []).forEach((item) => {
    doc.text(String(item.description || "").slice(0, 50), 20, y);
    doc.text(String(item.quantity ?? ""), 115, y);
    doc.text(pdfAmount(item.rate, currency), 150, y, { align: "right" });
    doc.text(pdfAmount(item.amount, currency), 190, y, { align: "right" });
    y += 6;
  });
  y += 4;
  doc.setLineWidth(0.5); doc.line(120, y, 190, y); y += 7;
  doc.setFontSize(13); doc.text(`Total: ${pdfAmount(invoice.total_amount, currency)}`, 190, y, { align: "right" });
  if (invoice.notes) {
    doc.setFontSize(10);
    doc.text(doc.splitTextToSize(String(invoice.notes), 170), 20, (y += 14));
  }
  return doc;
}
