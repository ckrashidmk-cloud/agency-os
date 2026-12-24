// Payslip PDFs. Load with import(): it brings in jsPDF. The embedded font prints ₹.
import { jsPDF } from "jspdf";
import { formatDate } from "@/lib/format";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";
import { pdfAmount } from "@/lib/invoicePdf";
import { documentDetailsFor } from "@/lib/invoiceDocument";
import { amountInWords } from "@/lib/invoices";
import { DEDUCTIONS, EARNINGS, monthLabel, paymentMethodLabel, payslipFigures } from "@/lib/payroll";

const LEFT = 15;
const RIGHT = 195;
const MIDDLE = 105;
const LINE = 5;

/**
 * @param {object} slip  a Payslip record
 * @param {{ agency, logo, doc }} options
 */
export function buildPayslipPdf(slip, { agency, logo = null, doc: given }) {
  const money = (value) => pdfAmount(value, slip.currency);
  const doc = usePdfFont(given || new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  const details = documentDetailsFor(slip.currency, agency, null);
  const figures = payslipFigures(slip);

  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let y = logoHeight ? 12 + logoHeight + 6 : 20;
  bold(true); doc.setFontSize(13); doc.text(agency.name, LEFT, y); bold(false);
  doc.setFontSize(9);
  [agency.address, agency.phone, agency.email].filter(Boolean)
    .forEach((line) => doc.splitTextToSize(String(line), 100).forEach((part) => doc.text(part, LEFT, (y += 4.5))));
  details.taxIds.forEach((id) => doc.text(`${id.label}: ${id.value}`, LEFT, (y += 4.5)));

  bold(true); doc.setFontSize(16); doc.text("PAYSLIP", RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(9);
  doc.text(slip.payslip_number || "Not numbered yet", RIGHT, 27, { align: "right" });
  doc.text(`Pay for ${monthLabel(slip.month)}`, RIGHT, 32, { align: "right" });
  y = Math.max(y, 32) + 10;

  bold(true); doc.setFontSize(10); doc.text(slip.person_name || "", LEFT, y); bold(false);
  doc.setFontSize(9);
  [
    slip.joining_date ? `Joined: ${formatDate(slip.joining_date)}` : "",
    slip.payment_method ? `Paid by: ${paymentMethodLabel(slip.payment_method)}` : "",
    Number(slip.unpaid_leave_days) > 0 ? `Unpaid leave: ${Number(slip.unpaid_leave_days)} day${Number(slip.unpaid_leave_days) === 1 ? "" : "s"}` : "",
  ].filter(Boolean).forEach((line) => doc.text(line, LEFT, (y += LINE)));
  y += 10;

  // Earnings on the left, deductions on the right.
  const column = (title, lines, x, width, total, totalLabel) => {
    let row = y;
    bold(true); doc.text(title, x, row); doc.text("Amount", x + width, row, { align: "right" }); bold(false);
    doc.setLineWidth(0.3); doc.line(x, row + 2, x + width, row + 2);
    row += 7;
    lines.forEach(({ label, value }) => {
      doc.text(label, x, row);
      doc.text(money(value), x + width, row, { align: "right" });
      row += LINE;
    });
    if (!lines.length) { doc.text("None", x, row); row += LINE; }
    doc.line(x, row - 2.5, x + width, row - 2.5);
    bold(true); doc.text(totalLabel, x, row + 1); doc.text(money(total), x + width, row + 1, { align: "right" }); bold(false);
    return row + 1;
  };
  const shown = (list) => list
    .map(({ key, label }) => ({ label: key === "other_deductions" && slip.other_deductions_note ? `${label} (${slip.other_deductions_note})` : label, value: Number(slip[key]) || 0 }))
    .filter((line, index) => line.value > 0 || (list === EARNINGS && index === 0));
  const left = column("Earnings", shown(EARNINGS), LEFT, MIDDLE - LEFT - 8, figures.earnings, "Total earnings");
  const right = column("Deductions", shown(DEDUCTIONS), MIDDLE + 2, RIGHT - MIDDLE - 2, figures.deductions, "Total deductions");
  y = Math.max(left, right) + 12;

  doc.setFillColor(240, 240, 240);
  doc.rect(LEFT, y - 6, RIGHT - LEFT, 16, "F");
  bold(true); doc.setFontSize(12);
  doc.text("Net pay", LEFT + 3, y);
  doc.text(money(figures.net), RIGHT - 3, y, { align: "right" });
  bold(false); doc.setFontSize(9);
  doc.text(amountInWords(figures.net, slip.currency), LEFT + 3, y + 6);
  y += 18;

  if ((slip.payments || []).length) {
    bold(true); doc.text("Payments", LEFT, y); bold(false);
    y += 6;
    slip.payments.forEach((payment) => {
      doc.text(`${formatDate(payment.date)}${payment.method ? ` · ${paymentMethodLabel(payment.method)}` : ""}${payment.reference ? ` · ${payment.reference}` : ""}`, LEFT, y);
      doc.text(money(payment.amount), RIGHT, y, { align: "right" });
      y += LINE;
    });
    bold(true);
    doc.text(figures.balance > 0 ? "Still to pay" : "Paid in full", LEFT, y + 1);
    if (figures.balance > 0) doc.text(money(figures.balance), RIGHT, y + 1, { align: "right" });
    bold(false);
    y += 12;
  }

  doc.setFontSize(8);
  doc.text("This is a computer-generated payslip.", LEFT, Math.max(y + 10, 270));
  return doc;
}
