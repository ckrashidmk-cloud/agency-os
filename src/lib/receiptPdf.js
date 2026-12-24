// Payment receipt PDFs, drawn from receiptDocument(). Load with import(): it brings in jsPDF.
import { jsPDF } from "jspdf";
import { formatDate } from "@/lib/format";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";
import { pdfAmount } from "@/lib/invoicePdf";
import { receiptDocument } from "@/lib/receiptDocument";

const LEFT = 20;
const RIGHT = 190;
const LINE = 4.5;

export function buildReceiptPdf(payment, invoice, state, { client = null, agency, logo = null } = {}) {
  const model = receiptDocument(payment, invoice, state, { client, ...(agency ? { agency } : {}) });
  const money = (value, currency = model.currency) => pdfAmount(value, currency);
  const doc = usePdfFont(new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");

  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let y = logoHeight ? 12 + logoHeight + 6 : 20;
  bold(true); doc.setFontSize(13); doc.text(model.seller.name, LEFT, y); bold(false);
  doc.setFontSize(9);
  model.seller.lines.forEach((line) => doc.text(String(line), LEFT, (y += LINE)));
  model.seller.taxIds.forEach((id) => doc.text(`${id.label}: ${id.value}`, LEFT, (y += LINE)));

  bold(true); doc.setFontSize(16); doc.text(model.title, RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(9);
  let metaY = 23;
  model.meta.forEach((item) => doc.text(`${item.label}: ${item.date ? formatDate(item.value) : item.value}`, RIGHT, (metaY += 5), { align: "right" }));
  y = Math.max(y, metaY) + 10;

  bold(true); doc.setFontSize(10); doc.text("Received from", LEFT, y); bold(false);
  doc.setFontSize(9);
  if (model.buyer.name) { bold(true); doc.text(model.buyer.name, LEFT, (y += 5)); bold(false); }
  model.buyer.lines.forEach((line) => doc.splitTextToSize(String(line), 110).forEach((part) => doc.text(part, LEFT, (y += LINE))));
  y += 10;

  const rows = (items) => items.forEach((row) => {
    doc.setFontSize(row.strong ? 11 : 9); bold(Boolean(row.strong));
    doc.text(row.label, LEFT, y);
    doc.text(row.amount !== undefined ? money(row.amount) : String(row.value), RIGHT, y, { align: "right" });
    bold(false);
    y += row.strong ? 7 : 5.5;
  });
  doc.setLineWidth(0.4); doc.line(LEFT, y - 4, RIGHT, y - 4);
  y += 2;
  rows(model.rows);
  y += 1;
  doc.setFontSize(9); bold(true); doc.text("Amount in words", LEFT, y); bold(false);
  doc.splitTextToSize(model.amountWords, RIGHT - LEFT).forEach((line) => doc.text(line, LEFT, (y += LINE)));
  y += 8;
  model.details.forEach((item) => {
    doc.text(`${item.label}: ${item.money ? money(item.value, item.money) : item.value}`, LEFT, y);
    y += LINE;
  });
  y += 6;
  bold(true); doc.setFontSize(10); doc.text("Against invoice", LEFT, y); bold(false);
  y += 6;
  rows(model.invoice);
  if (model.note) {
    y += 2;
    doc.setFontSize(9); bold(true); doc.text("Note", LEFT, y); bold(false);
    doc.splitTextToSize(model.note, RIGHT - LEFT).forEach((line) => doc.text(line, LEFT, (y += LINE)));
  }

  y += 16;
  doc.setFontSize(9);
  doc.text(model.signature, RIGHT, y, { align: "right" });
  doc.setLineWidth(0.2); doc.line(RIGHT - 55, y + 15, RIGHT, y + 15);
  doc.text("Authorised signatory", RIGHT, y + 20, { align: "right" });
  return doc;
}
