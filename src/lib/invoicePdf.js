// Invoice PDFs, drawn from invoiceDocument() so they match the live preview. They
// embed Noto Sans (see pdfAssets.js), so ₹ and other currency symbols print.
// Descriptions wrap in full, the item table runs over as many pages as needed
// (repeating its heading), and drafts get a light DRAFT watermark. No internal
// status is printed. Load this module with import(): it brings in jsPDF and the fonts.
import { jsPDF } from "jspdf";
import { currencyDisplay, formatCurrency, formatDate } from "@/lib/format";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";
import { agencyDetails, documentDetailsFor, invoiceDocument } from "@/lib/invoiceDocument";
import { storedTotals } from "@/lib/invoices";

export { agencyDetails, documentDetailsFor };

const settingsWindow = typeof window === "undefined" ? undefined : window;
const currentSettings = () => settingsWindow?.__AGENCY_OS_SETTINGS__ || {};

const LEFT = 20;
const RIGHT = 190;
const TOP = 20;
const BOTTOM = 277;
const LINE = 4.5;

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

const quantityText = (line) => {
  const qty = Number.isInteger(line.quantity) ? String(line.quantity) : String(Number(line.quantity.toFixed(3)));
  return line.unit ? `${qty} ${line.unit}` : qty;
};

/**
 * Build the invoice PDF. Returns the jsPDF document (the caller saves it).
 * @param {object} invoice  A saved invoice, or on-screen data (then pass `totals`).
 */
export function buildInvoicePdf(invoice, client, agency = agencyDetails(), { logo = null, doc: given, bank = null, totals, payments = null } = {}) {
  const model = invoiceDocument(invoice, totals || storedTotals(invoice), { client, agency, bank, payments });
  const money = (value) => pdfAmount(value, model.currency);
  const doc = usePdfFont(given || new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  let y = TOP;

  // Item table columns. HSN/SAC gets a column only when a line has one.
  const columns = model.showHsn
    ? { desc: LEFT + 7, descWidth: 78, hsn: 112, qty: 146, rate: 168, amount: RIGHT }
    : { desc: LEFT + 7, descWidth: 98, hsn: null, qty: 146, rate: 168, amount: RIGHT };
  const tableHeading = () => {
    doc.setFontSize(9); bold(true);
    doc.text("#", LEFT, y);
    doc.text("Description", columns.desc, y);
    if (columns.hsn) doc.text("HSN/SAC", columns.hsn, y);
    doc.text("Qty", columns.qty, y, { align: "right" });
    doc.text("Rate", columns.rate, y, { align: "right" });
    doc.text("Amount", columns.amount, y, { align: "right" });
    bold(false);
    y += 2;
    doc.setLineWidth(0.4); doc.line(LEFT, y, RIGHT, y);
    y += 5;
  };
  const room = (height, repeatHeading = false) => {
    if (y + height <= BOTTOM) return;
    doc.addPage();
    doc.setFont(PDF_FONT, "normal");
    y = TOP;
    if (repeatHeading) tableHeading();
    doc.setFontSize(9);
  };
  const paragraph = (text, width = RIGHT - LEFT) => {
    doc.setFontSize(9);
    for (const line of doc.splitTextToSize(String(text), width)) {
      room(LINE);
      doc.text(line, LEFT, y);
      y += LINE;
    }
  };

  // Header: logo and seller on the left; title and invoice details on the right.
  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let sellerY = logoHeight ? 12 + logoHeight + 6 : TOP;
  bold(true); doc.setFontSize(13); doc.text(model.seller.name, LEFT, sellerY); bold(false);
  doc.setFontSize(9);
  const sellerLine = (text) => doc.splitTextToSize(String(text), 95).forEach((line) => doc.text(line, LEFT, (sellerY += LINE)));
  model.seller.lines.forEach(sellerLine);
  model.seller.taxIds.forEach((id) => sellerLine(`${id.label}: ${id.value}`));

  bold(true); doc.setFontSize(18); doc.text(model.title, RIGHT, TOP, { align: "right" }); bold(false);
  doc.setFontSize(9);
  let metaY = TOP + 3;
  model.meta.forEach((item) => {
    doc.text(`${item.label}: ${item.date ? formatDate(item.value) : item.value}`, RIGHT, (metaY += 5), { align: "right" });
  });
  y = Math.max(sellerY, metaY) + 10;

  // Bill to.
  bold(true); doc.setFontSize(10); doc.text("Bill to", LEFT, y); bold(false);
  y += 5;
  doc.setFontSize(9);
  if (model.buyer.name) { bold(true); doc.text(model.buyer.name, LEFT, y); bold(false); y += LINE; }
  model.buyer.lines.forEach((text) => doc.splitTextToSize(String(text), 110).forEach((line) => { doc.text(line, LEFT, y); y += LINE; }));
  if (model.buyer.taxId) { doc.text(`${model.buyer.taxId.label}: ${model.buyer.taxId.value}`, LEFT, y); y += LINE; }
  y += 6;

  // Items: full descriptions, wrapped. A long one continues on the next page,
  // and the heading repeats there.
  tableHeading();
  doc.setFontSize(9);
  model.lines.forEach((line, index) => {
    const descLines = doc.splitTextToSize(line.description || "", columns.descWidth);
    const count = Math.max(1, descLines.length);
    let start = 0;
    while (start < count) {
      room(LINE + 1.5, true);
      const fits = Math.max(1, Math.floor((BOTTOM - y) / LINE));
      const part = descLines.slice(start, start + fits);
      if (start === 0) {
        doc.text(String(index + 1), LEFT, y);
        if (columns.hsn && line.hsn) doc.text(line.hsn, columns.hsn, y);
        doc.text(quantityText(line), columns.qty, y, { align: "right" });
        doc.text(money(line.rate), columns.rate, y, { align: "right" });
        doc.text(money(line.amount), columns.amount, y, { align: "right" });
      }
      if (part.length) doc.text(part, columns.desc, y);
      const used = Math.max(1, part.length);
      y += used * LINE;
      start += used;
    }
    y += 1.5;
  });
  doc.setLineWidth(0.3); doc.line(LEFT, y - 2, RIGHT, y - 2);
  y += 3;

  // Totals, right aligned.
  model.rows.forEach((row) => {
    room(row.strong ? 7 : 5.5);
    doc.setFontSize(row.strong ? 11 : 9); bold(Boolean(row.strong));
    doc.text(row.label, 150, y, { align: "right" });
    doc.text(money(row.amount), RIGHT, y, { align: "right" });
    bold(false);
    y += row.strong ? 7 : 5.5;
  });
  y += 2;
  room(10);
  doc.setFontSize(9); bold(true); doc.text("Amount in words", LEFT, y); bold(false);
  y += LINE;
  paragraph(model.amountWords);

  const section = (title, text) => {
    if (!text) return;
    y += 4;
    room(10);
    bold(true); doc.setFontSize(10); doc.text(title, LEFT, y); bold(false);
    y += 5;
    paragraph(text);
  };
  if (model.schedule.length) {
    section("Payment schedule", model.schedule.map((part) => [
      part.label,
      money(part.amount),
      part.due_date ? `due ${formatDate(part.due_date)}` : "",
    ].filter(Boolean).join(" · ")).join("\n"));
  }
  section("Payment terms", model.paymentTerms);
  section("Notes", model.notes);
  section("Terms", model.terms);

  if (model.banks.length) {
    y += 4;
    room(10);
    bold(true); doc.setFontSize(10); doc.text("Payment details", LEFT, y); bold(false);
    y += 1;
    doc.setFontSize(9);
    model.banks.forEach((block) => {
      room(6 + block.lines.length * LINE);
      if (model.banks.length > 1) { bold(true); doc.text(block.title, LEFT, (y += 5)); bold(false); }
      block.lines.forEach((line) => doc.text(`${line.label}: ${line.value}`, LEFT, (y += LINE)));
    });
    y += 2;
  }

  // Signature space.
  y += 10;
  room(26);
  doc.setFontSize(9);
  doc.text(model.signature, RIGHT, y, { align: "right" });
  doc.setLineWidth(0.2); doc.line(RIGHT - 55, y + 15, RIGHT, y + 15);
  doc.text("Authorised signatory", RIGHT, y + 20, { align: "right" });

  // Page numbers, and the light watermark on drafts.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    if (pages > 1) {
      doc.setFontSize(8); doc.setTextColor(120);
      doc.text(`Page ${page} of ${pages}`, RIGHT, 290, { align: "right" });
      doc.setTextColor(0);
    }
    if (model.watermark) {
      const light = typeof doc.GState === "function" ? new doc.GState({ opacity: 0.08 }) : null;
      if (light) doc.setGState(light);
      bold(true); doc.setFontSize(110); doc.setTextColor(150);
      doc.text(model.watermark, 105, 190, { align: "center", angle: 35 });
      doc.setTextColor(0); bold(false);
      if (light) doc.setGState(new doc.GState({ opacity: 1 }));
    }
  }
  return doc;
}
