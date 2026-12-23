// Invoice PDFs. They embed Noto Sans (see pdfAssets.js), so ₹ and other currency
// symbols print. Amounts follow the workspace's "Show currency as" setting.
// Load this module with import() when a PDF is made: it brings in jsPDF and the fonts.
import { jsPDF } from "jspdf";
import { currencyDisplay, formatCurrency, formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";

const settingsWindow = typeof window === "undefined" ? undefined : window;
const currentSettings = () => settingsWindow?.__AGENCY_OS_SETTINGS__ || {};

/**
 * "₹1,00,000.00" or, when the workspace shows codes, "INR 1,00,000.00". Latin digits
 * and plain spaces only, so every character is in the embedded font.
 */
export function pdfAmount(amount, currency, display = currencyDisplay()) {
  const code = currency || currentSettings().default_currency || "INR";
  const locale = currentSettings().default_language || (code === "INR" ? "en-IN" : "en-US");
  let text;
  try {
    text = formatCurrency(amount, code, { display, locale: `${locale}-u-nu-latn` });
  } catch {
    text = formatCurrency(amount, code, { display, locale: "en-US" });
  }
  return text.replace(/[\u00a0\u202f\u2009]/g, " ");
}

/** Agency details for the PDF header, from workspace settings. */
export function agencyDetails(settings = currentSettings()) {
  return {
    name: settings.workspace_name?.trim() || "Agency OS",
    email: settings.agency_email?.trim() || "",
    phone: settings.agency_phone?.trim() || "",
    logoUrl: settings.logo_url || "",
  };
}

/** Build the invoice PDF. Returns the jsPDF document (the caller saves it). */
export function buildInvoicePdf(invoice, client, agency = agencyDetails(), { logo = null, doc: given } = {}) {
  const currency = recordCurrency(invoice);
  const doc = usePdfFont(given || new jsPDF());
  let y = 20;

  // Logo and agency, top left; "INVOICE" and its details, top right.
  const logoHeight = drawLogo(doc, logo, 20, 12);
  if (logoHeight) y = 12 + logoHeight + 6;
  doc.setFont(PDF_FONT, "bold"); doc.setFontSize(14); doc.text(agency.name, 20, y); doc.setFont(PDF_FONT, "normal");
  doc.setFontSize(10);
  let agencyY = y;
  if (agency.email) doc.text(agency.email, 20, (agencyY += 6));
  if (agency.phone) doc.text(agency.phone, 20, (agencyY += 5));

  doc.setFont(PDF_FONT, "bold"); doc.setFontSize(20); doc.text("INVOICE", 190, 20, { align: "right" }); doc.setFont(PDF_FONT, "normal");
  doc.setFontSize(10);
  let metaY = 20;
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
  doc.setFont(PDF_FONT, "bold"); doc.setFontSize(13); doc.text(`Total: ${pdfAmount(invoice.total_amount, currency)}`, 190, y, { align: "right" }); doc.setFont(PDF_FONT, "normal");
  if (invoice.notes) {
    doc.setFontSize(10);
    doc.text(doc.splitTextToSize(String(invoice.notes), 170), 20, (y += 14));
  }
  return doc;
}
