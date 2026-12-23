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
    expect(texts).toContain("Total: AED 0.00");
  });
});
