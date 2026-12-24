import { beforeEach, describe, expect, it } from "vitest";
import { agencyDetails, buildInvoicePdf } from "./invoicePdf";
import { invoiceTotals } from "./invoices";
import { recordText } from "@/test/pdfText";

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", workspace_name: "Pumpkin", legal_name: "Pumpkin Media Pvt Ltd", gstin: "32ABCDE1234F1Z5" };
});

const base = {
  invoice_number: "INV/2026-27/0001", status: "sent", issue_date: "2026-12-24", due_date: "2026-12-31", currency: "INR",
  client_snapshot: { name: "Kochi Foods", address: "MG Road, Kochi", tax_id: "32AAAAA0000A1Z5" },
  client_tax_id: "32AAAAA0000A1Z5",
};
const pdfText = (invoice) => recordText((doc) => buildInvoicePdf(invoice, null, agencyDetails(), { doc, totals: invoiceTotals(invoice) }));

describe("invoice PDF layout", () => {
  it("a tax invoice is titled TAX INVOICE, with HSN/SAC, CGST and SGST, place of supply and both GSTINs", () => {
    const invoice = { ...base, tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18, place_of_supply: "Kerala (32)", items: [{ description: "Social media", hsn_sac: "998361", quantity: 1, rate: 10000 }] };
    const text = pdfText(invoice);
    expect(text).toContain("TAX INVOICE");
    expect(text).toEqual(expect.arrayContaining(["HSN/SAC", "998361", "CGST @ 9%", "SGST @ 9%", "₹900.00", "₹11,800.00", "GSTIN: 32ABCDE1234F1Z5", "GSTIN: 32AAAAA0000A1Z5", "Place of supply: Kerala (32)", "Kochi Foods", "MG Road, Kochi"]));
    expect(text).toContain("Rupees Eleven Thousand Eight Hundred Only");
  });

  it("without tax it is titled INVOICE, and proformas PROFORMA INVOICE", () => {
    const plain = { ...base, items: [{ description: "Logo", quantity: 1, rate: 5000 }] };
    expect(pdfText(plain)).toContain("INVOICE");
    expect(pdfText(plain)).not.toContain("TAX INVOICE");
    expect(pdfText(plain).join(" ")).not.toMatch(/HSN|CGST|IGST/);
    expect(pdfText({ ...plain, invoice_type: "proforma", invoice_number: "PI/2026-27/0001" })).toEqual(expect.arrayContaining(["PROFORMA INVOICE", "Proforma no.: PI/2026-27/0001"]));
  });

  it("shows the advance paid and balance due, in words too", () => {
    const text = pdfText({ ...base, items: [{ description: "Website", quantity: 1, rate: 100000 }], advance_paid: 50000 });
    expect(text).toEqual(expect.arrayContaining(["Advance paid", "-₹50,000.00", "Balance due", "₹50,000.00"]));
    expect(text).toContain("Rupees Fifty Thousand Only");
  });

  it("prints no status; a draft gets only a light DRAFT watermark", () => {
    const sent = pdfText({ ...base, items: [{ description: "Logo", quantity: 1, rate: 5000 }] });
    expect(sent.join(" ")).not.toMatch(/Status|SENT|DRAFT/);
    const draft = pdfText({ ...base, invoice_number: "", status: "draft", items: [{ description: "Logo", quantity: 1, rate: 5000 }] });
    expect(draft).toContain("DRAFT");
    expect(draft).toContain("Invoice no.: Draft");
    expect(draft.join(" ")).not.toMatch(/Status/);
  });

  it("prints long descriptions in full and runs over pages, repeating the table heading", () => {
    const long = "Monthly social media management covering planning, copywriting, design, scheduling and reporting for Instagram, Facebook and LinkedIn, with two rounds of changes.";
    const invoice = { ...base, items: Array.from({ length: 30 }, (_, i) => ({ description: `${i + 1}. ${long}`, quantity: 1, rate: 1000 })) };
    const text = pdfText(invoice);
    expect(text.filter((line) => line === "Description").length).toBeGreaterThan(1);
    expect(text.some((line) => /^Page 1 of [2-9]$/.test(line))).toBe(true);
    // Every word of the last description is there.
    expect(text.join(" ").replace(/\s+/g, " ")).toContain("with two rounds of changes.");
    expect(text).toEqual(expect.arrayContaining(["For Pumpkin Media Pvt Ltd", "Authorised signatory"]));
  });
});
