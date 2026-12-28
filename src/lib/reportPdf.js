// Report PDFs. Load with import(): it brings in jsPDF. The embedded font prints ₹.
import { jsPDF } from "jspdf";
import { currencyCode, formatDate, formatDuration } from "@/lib/format";
import { PDF_FONT, drawLogo, drawText, needsPicture, usePdfFont } from "@/lib/pdfAssets";
import { pdfAmount } from "@/lib/invoicePdf";
import { documentDetailsFor } from "@/lib/invoiceDocument";
import { cellValue } from "@/lib/reports";

const LEFT = 15;
const RIGHT = 195;
const LINE = 4.2;
const BOTTOM = 280;

/** A cell as printed: money with the workspace symbol, hours with "h", dates as on the page. */
export function printedCell(value, column, currency = currencyCode()) {
  const plain = cellValue(value);
  if (plain === "" || plain == null) return "";
  if (column.type === "money") return pdfAmount(plain, currency);
  if (column.type === "hours") return `${Number(plain).toFixed(2)} h`;
  if (column.type === "duration") return formatDuration(Number(plain));
  if (column.type === "date") return formatDate(plain);
  return String(plain);
}

const numeric = (column) => ["money", "hours", "number", "duration"].includes(column.type);

/**
 * @param {object} report  one entry of buildReports()
 * @param {{ agency, logo, range, previous, doc }} options
 */
export function buildReportPdf(report, { agency, logo = null, range, doc: given }) {
  const currency = currencyCode();
  const doc = usePdfFont(given || new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  const details = documentDetailsFor(currency, agency, null);

  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let y = logoHeight ? 12 + logoHeight + 6 : 20;
  bold(true); doc.setFontSize(13); drawText(doc, agency.name, LEFT, y, { bold: true }); bold(false);
  doc.setFontSize(9);
  [agency.address, agency.phone, agency.email].filter(Boolean)
    .forEach((line) => doc.splitTextToSize(String(line), 100).forEach((part) => doc.text(part, LEFT, (y += LINE))));
  details.taxIds.forEach((id) => doc.text(`${id.label}: ${id.value}`, LEFT, (y += LINE)));

  bold(true); doc.setFontSize(15); doc.text(report.title.toUpperCase(), RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(9);
  doc.text(`${range.label}: ${formatDate(range.from)} to ${formatDate(range.to)}`, RIGHT, 27, { align: "right" });
  // Time reports have no money: no currency line.
  if (report.sections.some((section) => section.columns.some((column) => column.type === "money"))) doc.text(`Amounts in ${currency}`, RIGHT, 32, { align: "right" });
  y = Math.max(y, 32) + 10;

  const room = (needed, redraw) => {
    if (y + needed <= BOTTOM) return;
    doc.addPage();
    y = 20;
    redraw?.();
  };

  for (const section of report.sections) {
    const columns = section.columns;
    // The first column takes what the number columns leave.
    const numberWidth = Math.min(32, (RIGHT - LEFT) / (columns.length + 1));
    const textColumns = columns.filter((column) => !numeric(column));
    const textWidth = (RIGHT - LEFT - numberWidth * (columns.length - textColumns.length)) / Math.max(1, textColumns.length);
    const positions = [];
    let x = LEFT;
    for (const column of columns) {
      const width = numeric(column) ? numberWidth : textWidth;
      positions.push({ column, x, width });
      x += width;
    }
    const header = () => {
      bold(true); doc.setFontSize(8.5);
      positions.forEach(({ column, x: left, width }) => {
        const label = doc.splitTextToSize(column.label || "", width - 2)[0] || "";
        if (numeric(column)) doc.text(label, left + width, y, { align: "right" });
        else doc.text(label, left, y);
      });
      bold(false);
      doc.setLineWidth(0.3); doc.line(LEFT, y + 1.8, RIGHT, y + 1.8);
      y += 6;
    };
    const line = (row, strong = false) => {
      const cells = positions.map(({ column, width }) => {
        const text = printedCell(row[column.key], column, currency);
        // Text the font cannot print is one picture line, shrunk to the column.
        return numeric(column) || needsPicture(text) ? [text] : doc.splitTextToSize(text, width - 2);
      });
      const height = Math.max(1, ...cells.map((parts) => parts.length)) * LINE;
      room(height + 1.5, header);
      bold(strong); doc.setFontSize(8.5);
      positions.forEach(({ column, x: left, width }, index) => {
        cells[index].forEach((part, partIndex) => {
          if (numeric(column)) doc.text(part, left + width, y + partIndex * LINE, { align: "right" });
          else drawText(doc, part, left, y + partIndex * LINE, { maxWidth: width - 2, bold: strong });
        });
      });
      bold(false);
      y += height + 1.5;
    };

    room(20);
    bold(true); doc.setFontSize(10.5); drawText(doc, section.title, LEFT, y, { bold: true }); bold(false);
    y += 6;
    header();
    if (!section.rows.length) {
      doc.setFontSize(8.5);
      doc.text(section.empty || "Nothing in this period.", LEFT, y);
      y += 6;
    }
    section.rows.forEach((row) => line(row));
    if (section.total && section.rows.length) {
      doc.setLineWidth(0.2); doc.line(LEFT, y - 2.5, RIGHT, y - 2.5);
      line(section.total, true);
    }
    if (section.note) {
      doc.setFontSize(7.5);
      doc.splitTextToSize(section.note, RIGHT - LEFT).forEach((part) => { room(LINE); doc.text(part, LEFT, y); y += 3.6; });
    }
    y += 6;
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.text(`Page ${page} of ${pages}`, RIGHT, 290, { align: "right" });
  }
  return doc;
}
