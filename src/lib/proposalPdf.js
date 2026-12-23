// Proposal PDFs: logo, agency and client details, items, totals, every section
// and an acceptance line. Uses the embedded Noto Sans, so ₹ prints.
// Load with import() when a PDF is made: it brings in jsPDF and the fonts.
import { jsPDF } from "jspdf";
import { formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { PDF_FONT, drawLogo, usePdfFont } from "@/lib/pdfAssets";
import { agencyDetails, pdfAmount } from "@/lib/invoicePdf";
import { PROPOSAL_SECTIONS, proposalTotals } from "@/lib/proposals";

const LEFT = 20;
const RIGHT = 190;
const WIDTH = RIGHT - LEFT;
const PAGE_BOTTOM = 280;

export function buildProposalPdf(proposal, client, agency = agencyDetails(), { logo = null, doc: given } = {}) {
  const doc = usePdfFont(given || new jsPDF());
  const currency = recordCurrency(proposal);
  const money = (value) => pdfAmount(value, currency);
  let y = 20;

  const room = (height, bottom = PAGE_BOTTOM) => {
    if (y + height <= bottom) return;
    doc.addPage();
    doc.setFont(PDF_FONT, "normal");
    y = 20;
  };
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  const paragraph = (text, size = 10, lineHeight = 5) => {
    doc.setFontSize(size);
    for (const line of doc.splitTextToSize(String(text), WIDTH)) {
      room(lineHeight);
      doc.text(line, LEFT, y);
      y += lineHeight;
    }
  };

  // Header: logo and agency on the left, "PROPOSAL" and its details on the right.
  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let agencyY = logoHeight ? 12 + logoHeight + 6 : 20;
  bold(true); doc.setFontSize(14); doc.text(agency.name, LEFT, agencyY); bold(false);
  doc.setFontSize(10);
  if (agency.email) doc.text(agency.email, LEFT, (agencyY += 6));
  if (agency.phone) doc.text(agency.phone, LEFT, (agencyY += 5));

  bold(true); doc.setFontSize(20); doc.text("PROPOSAL", RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(10);
  let metaY = 20;
  if (proposal.proposal_number) doc.text(proposal.proposal_number, RIGHT, (metaY += 8), { align: "right" });
  doc.text(`Issue date: ${formatDate(proposal.issue_date)}`, RIGHT, (metaY += 6), { align: "right" });
  if (proposal.valid_until) doc.text(`Valid until: ${formatDate(proposal.valid_until)}`, RIGHT, (metaY += 6), { align: "right" });
  y = Math.max(agencyY, metaY) + 12;

  // Client.
  bold(true); doc.setFontSize(11); doc.text("Prepared for", LEFT, y); bold(false);
  doc.setFontSize(10);
  const clientLines = [
    client?.company_name || client?.name || "—",
    client?.contact_person,
    client?.email,
    client?.phone,
    client?.address,
  ].filter(Boolean);
  for (const line of clientLines) doc.text(String(line), LEFT, (y += 5));
  y += 10;

  // Title.
  bold(true); paragraph(proposal.title || "Proposal", 14, 7); bold(false);
  y += 3;

  // Items.
  const { lines, subtotal, discount, tax, total } = proposalTotals(proposal);
  room(14);
  bold(true); doc.setFontSize(10);
  doc.text("Description", LEFT, y); doc.text("Qty", 118, y, { align: "right" }); doc.text("Rate", 152, y, { align: "right" }); doc.text("Amount", RIGHT, y, { align: "right" });
  bold(false);
  y += 3; doc.setLineWidth(0.4); doc.line(LEFT, y, RIGHT, y); y += 6;
  for (const item of lines) {
    const description = doc.splitTextToSize(String(item.description || ""), 85);
    room(description.length * 5 + 2);
    doc.text(description, LEFT, y);
    doc.text(String(item.quantity ?? ""), 118, y, { align: "right" });
    doc.text(money(item.rate), 152, y, { align: "right" });
    doc.text(money(item.amount), RIGHT, y, { align: "right" });
    y += description.length * 5 + 2;
  }
  room(30);
  y += 2; doc.line(120, y, RIGHT, y); y += 6;
  const totalLine = (label, value) => { doc.text(label, 152, y, { align: "right" }); doc.text(value, RIGHT, y, { align: "right" }); y += 6; };
  totalLine("Subtotal", money(subtotal));
  if (discount) totalLine(`Discount (${Number(proposal.discount_percent)}%)`, `- ${money(discount)}`);
  if (proposal.tax_enabled) totalLine(`Tax (${Number(proposal.tax_percent) || 0}%)`, money(tax));
  bold(true); doc.setFontSize(12); totalLine("Total", money(total)); bold(false);
  if (Number(proposal.advance_percent) > 0) {
    doc.setFontSize(10);
    totalLine(`Advance (${Number(proposal.advance_percent)}%)`, money(total * Number(proposal.advance_percent) / 100));
  }
  y += 4;

  // Sections, in order; empty ones are left out.
  for (const section of PROPOSAL_SECTIONS) {
    const text = String(proposal[section.key] || "").trim();
    if (!text) continue;
    room(14);
    bold(true); doc.setFontSize(11); doc.text(section.label, LEFT, y); bold(false);
    y += 6;
    paragraph(text);
    y += 4;
  }

  // Acceptance.
  // About 28 mm, kept together. It may run lower than the rest (a 10 mm margin),
  // so it stays with the terms when it can.
  room(28, 287);
  y += 2;
  bold(true); doc.setFontSize(11); doc.text("Acceptance", LEFT, y); bold(false);
  y += 6;
  paragraph(`We accept this proposal${proposal.proposal_number ? ` (${proposal.proposal_number})` : ""} and its terms.`);
  y += 9;
  doc.setFontSize(10);
  doc.line(LEFT, y, 95, y); doc.line(115, y, RIGHT, y);
  y += 5;
  doc.text("Name and signature", LEFT, y); doc.text("Date", 115, y);
  return doc;
}
