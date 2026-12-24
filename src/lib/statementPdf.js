// Client statement PDFs. Load with import(): it brings in jsPDF.
import { jsPDF } from "jspdf";
import { formatDate } from "@/lib/format";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";
import { pdfAmount } from "@/lib/invoicePdf";
import { documentDetailsFor } from "@/lib/invoiceDocument";
import { AGEING_BUCKETS } from "@/lib/statements";

const LEFT = 15;
const RIGHT = 195;
const LINE = 4.5;
const BOTTOM = 280;
const COLUMNS = { date: LEFT, label: LEFT + 24, debit: 140, credit: 166, balance: RIGHT };

/**
 * @param {object} statement  one entry of buildStatements()
 * @param {{ client, agency, bank, logo, from, to }} options
 */
export function buildStatementPdf(statement, { client = null, agency, bank = null, logo = null, from, to, doc: given }) {
  const money = (value) => pdfAmount(value, statement.currency);
  const doc = usePdfFont(given || new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  const details = documentDetailsFor(statement.currency, agency, bank);

  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let y = logoHeight ? 12 + logoHeight + 6 : 20;
  bold(true); doc.setFontSize(13); doc.text(agency.name, LEFT, y); bold(false);
  doc.setFontSize(9);
  [agency.address, agency.phone, agency.email, agency.website].filter(Boolean)
    .forEach((line) => doc.splitTextToSize(String(line), 100).forEach((part) => doc.text(part, LEFT, (y += LINE))));
  details.taxIds.forEach((id) => doc.text(`${id.label}: ${id.value}`, LEFT, (y += LINE)));

  bold(true); doc.setFontSize(16); doc.text("STATEMENT", RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(9);
  doc.text(`${formatDate(from)} to ${formatDate(to)}`, RIGHT, 27, { align: "right" });
  doc.text(`Currency: ${statement.currency}`, RIGHT, 32, { align: "right" });
  y = Math.max(y, 32) + 10;

  bold(true); doc.setFontSize(10); doc.text("Statement for", LEFT, y); bold(false);
  doc.setFontSize(9);
  const clientName = client?.company_name || client?.name || "";
  if (clientName) { bold(true); doc.text(clientName, LEFT, (y += 5)); bold(false); }
  [client?.contact_person, client?.billing_address, client?.tax_id ? `Tax ID: ${client.tax_id}` : ""].filter(Boolean)
    .forEach((line) => doc.splitTextToSize(String(line), 110).forEach((part) => doc.text(part, LEFT, (y += LINE))));
  y += 10;

  const header = () => {
    bold(true); doc.setFontSize(9);
    doc.text("Date", COLUMNS.date, y);
    doc.text("Details", COLUMNS.label, y);
    doc.text("Invoiced", COLUMNS.debit, y, { align: "right" });
    doc.text("Received", COLUMNS.credit, y, { align: "right" });
    doc.text("Balance", COLUMNS.balance, y, { align: "right" });
    bold(false);
    doc.setLineWidth(0.3); doc.line(LEFT, y + 2, RIGHT, y + 2);
    y += 7;
  };
  const room = (needed) => {
    if (y + needed <= BOTTOM) return;
    doc.addPage();
    y = 20;
    header();
  };

  header();
  doc.text(formatDate(from), COLUMNS.date, y);
  bold(true); doc.text("Opening balance", COLUMNS.label, y); bold(false);
  doc.text(money(statement.opening), COLUMNS.balance, y, { align: "right" });
  y += 6;
  statement.rows.forEach((row) => {
    const label = doc.splitTextToSize(`${row.label}${row.ref && row.kind !== "invoice" ? ` (${row.ref})` : ""}`, COLUMNS.debit - COLUMNS.label - 22);
    room(label.length * LINE + 2);
    doc.text(formatDate(row.date), COLUMNS.date, y);
    label.forEach((part, index) => doc.text(part, COLUMNS.label, y + index * LINE));
    if (row.debit) doc.text(money(row.debit), COLUMNS.debit, y, { align: "right" });
    if (row.credit) doc.text(money(row.credit), COLUMNS.credit, y, { align: "right" });
    doc.text(money(row.balance), COLUMNS.balance, y, { align: "right" });
    y += Math.max(1, label.length) * LINE + 1.5;
  });
  room(10);
  doc.setLineWidth(0.3); doc.line(LEFT, y - 2, RIGHT, y - 2);
  y += 3;
  bold(true); doc.setFontSize(11);
  doc.text("Closing balance", COLUMNS.label, y);
  doc.text(money(statement.closing), COLUMNS.balance, y, { align: "right" });
  bold(false); doc.setFontSize(9);
  y += 10;

  room(40);
  bold(true); doc.setFontSize(10); doc.text("Summary", LEFT, y); bold(false); doc.setFontSize(9);
  y += 6;
  const summary = [
    ["Opening balance", statement.opening],
    ["Invoices", statement.totals.invoiced],
    ["Payments received", -statement.totals.paid],
    ["TDS deducted by you", -statement.totals.tds],
    ...(statement.totals.markedPaid ? [["Marked paid", -statement.totals.markedPaid]] : []),
    ["Closing balance", statement.closing],
  ];
  summary.forEach(([label, value]) => {
    doc.text(label, LEFT, y);
    doc.text(money(value), LEFT + 90, y, { align: "right" });
    y += 5;
  });
  y += 5;

  room(30);
  bold(true); doc.setFontSize(10); doc.text("Ageing on the end date", LEFT, y); bold(false); doc.setFontSize(9);
  y += 6;
  AGEING_BUCKETS.forEach(({ key, label }) => {
    doc.text(label, LEFT, y);
    doc.text(money(statement.ageing[key]), LEFT + 90, y, { align: "right" });
    y += 5;
  });

  if (details.banks.length) {
    y += 6;
    details.banks.forEach((block) => {
      room(block.lines.length * LINE + 8);
      bold(true); doc.setFontSize(10); doc.text(block.title, LEFT, y); bold(false); doc.setFontSize(9);
      block.lines.forEach((line) => doc.text(`${line.label}: ${line.value}`, LEFT, (y += LINE)));
      y += 6;
    });
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.text(`Page ${page} of ${pages}`, RIGHT, 290, { align: "right" });
  }
  return doc;
}
