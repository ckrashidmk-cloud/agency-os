import { describe, it, expect, beforeEach } from "vitest";
import { agencyDetails, buildInvoicePdf, pdfAmount } from "./invoicePdf";
import { recordText, usesCharacter } from "@/test/pdfText";

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = {
    default_currency: "INR", workspace_name: "Pumpkin Media", agency_email: "hello@example.com", agency_phone: "+91 90000 00000",
  };
});

describe("invoice PDF", () => {
  it("writes amounts with the symbol by default, and the code when the workspace shows codes", () => {
    expect(pdfAmount(10000, "INR")).toBe("₹10,000.00");
    expect(pdfAmount(100000, "INR")).toBe("₹1,00,000.00");
    expect(pdfAmount(2500.5, "AED")).toMatch(/^AED 2,500\.50$/);
    window.__AGENCY_OS_SETTINGS__.currency_display = "code";
    expect(pdfAmount(10000, "INR")).toBe("INR 10,000.00");
  });

  it("uses plain spaces and Latin digits", () => {
    window.__AGENCY_OS_SETTINGS__.default_language = "fr-FR";
    expect(pdfAmount(10000, "EUR")).toMatch(/^10 000,00 €$/);
    window.__AGENCY_OS_SETTINGS__.default_language = "ar-EG";
    expect(pdfAmount(10, "INR")).toMatch(/10/);
  });

  it("embeds a font that has ₹ and prints it", () => {
    const invoice = { invoice_number: "INV-1001", status: "sent", issue_date: "2026-12-01", items: [{ description: "Design", quantity: 1, rate: 10000, amount: 10000 }], total_amount: 10000, currency: "INR" };
    const pdf = buildInvoicePdf(invoice, { company_name: "Acme Corp" }, agencyDetails()).output();
    expect(pdf).toContain("NotoSans");
    expect(usesCharacter(pdf, "₹")).toBe(true);
  });

  it("shows the agency, its contact details and the issue date", () => {
    const invoice = { invoice_number: "INV-1001", status: "sent", issue_date: "2026-12-01", due_date: "2026-12-15", currency: "AED", items: [], total_amount: 0 };
    const texts = recordText((doc) => buildInvoicePdf(invoice, { company_name: "Acme Corp" }, agencyDetails(), { doc }));
    expect(texts).toEqual(expect.arrayContaining(["Pumpkin Media", "hello@example.com", "+91 90000 00000", "Acme Corp"]));
    expect(texts.some((t) => t.startsWith("Issue date: ") && t !== "Issue date: ")).toBe(true);
    expect(texts).toEqual(expect.arrayContaining(["Total", "AED 0.00"]));
  });
});

describe("invoice PDF business and bank details", () => {
  const BANK = {
    india_account_name: "Pumpkin Media Pvt Ltd", india_bank_name: "HDFC Bank", india_account_number: "50100123456789", india_ifsc: "HDFC0001234", india_branch: "",
    uae_account_name: "Pumpkin Media FZ", uae_bank_name: "Emirates NBD", uae_account_number: "", uae_iban: "AE070331234567890123456", uae_swift: "EBILAEAD", uae_branch: "",
  };
  const invoice = (currency) => ({ invoice_number: "INV-7", status: "sent", issue_date: "2026-12-01", items: [], total_amount: 100, currency });

  beforeEach(() => {
    window.__AGENCY_OS_SETTINGS__ = {
      default_currency: "INR", workspace_name: "Pumpkin", legal_name: "Pumpkin Media Pvt Ltd",
      business_address: "12 Park Street\nKochi 682001", website: "pumk.example", gstin: "32ABCDE1234F1Z5", uae_trn: "100123456700003",
    };
  });

  it("an INR invoice shows the legal name, address, website, GSTIN and India bank, not the UAE ones", () => {
    const text = recordText((doc) => buildInvoicePdf(invoice("INR"), null, agencyDetails(), { doc, bank: BANK })).join("\n");
    expect(text).toContain("Pumpkin Media Pvt Ltd");
    expect(text).toContain("12 Park Street");
    expect(text).toContain("pumk.example");
    expect(text).toContain("GSTIN: 32ABCDE1234F1Z5");
    expect(text).toContain("Payment details");
    expect(text).toContain("IFSC: HDFC0001234");
    expect(text).not.toMatch(/TRN|IBAN|Emirates NBD/);
    // Empty fields are left out.
    expect(text).not.toContain("Branch:");
  });

  it("an AED invoice shows the TRN and UAE bank, not the India ones", () => {
    const text = recordText((doc) => buildInvoicePdf(invoice("AED"), null, agencyDetails(), { doc, bank: BANK })).join("\n");
    expect(text).toContain("TRN: 100123456700003");
    expect(text).toContain("IBAN: AE070331234567890123456");
    expect(text).toContain("SWIFT / BIC: EBILAEAD");
    expect(text).not.toMatch(/GSTIN|IFSC|HDFC/);
    expect(text).not.toContain("Account number:");
  });

  it("another currency shows whichever details are filled in", () => {
    const text = recordText((doc) => buildInvoicePdf(invoice("USD"), null, agencyDetails(), { doc, bank: BANK })).join("\n");
    expect(text).toContain("Bank details (India)");
    expect(text).toContain("Bank details (UAE)");
    expect(text).toContain("GSTIN: 32ABCDE1234F1Z5");
  });

  it("leaves everything out when nothing is filled in, or bank details did not load", () => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", workspace_name: "Pumpkin" };
    const text = recordText((doc) => buildInvoicePdf(invoice("INR"), null, agencyDetails(), { doc, bank: null })).join("\n");
    expect(text).toContain("Pumpkin");
    expect(text).not.toMatch(/GSTIN|Payment details|undefined/);
  });
});
