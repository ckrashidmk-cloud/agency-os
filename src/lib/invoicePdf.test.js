import { describe, it, expect, beforeEach } from "vitest";
import { agencyDetails, buildInvoicePdf, pdfAmount } from "./invoicePdf";

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = {
    default_currency: "INR", workspace_name: "Pumpkin Media", agency_email: "hello@example.com", agency_phone: "+91 90000 00000",
  };
});

describe("invoice PDF", () => {
  it("writes amounts with the currency code, since the PDF font cannot print ₹", () => {
    expect(pdfAmount(10000, "INR")).toBe("INR 10,000.00");
    expect(pdfAmount(100000, "INR")).toBe("INR 1,00,000.00");
    expect(pdfAmount(2500.5, "AED")).toBe("AED 2,500.50");
  });

  it("prints only characters the built-in font has", () => {
    window.__AGENCY_OS_SETTINGS__.default_language = "fr-FR";
    expect(pdfAmount(10000, "EUR")).toMatch(/^EUR 10 000,00$/);
  });

  it("shows the agency, its contact details, the issue date and coded amounts", () => {
    const invoice = {
      invoice_number: "INV-1001", status: "sent", issue_date: "2026-12-01", due_date: "2026-12-15",
      currency: "AED", items: [{ description: "Social media", quantity: 1, rate: 10000, amount: 10000 }], total_amount: 10000,
    };
    const pdf = buildInvoicePdf(invoice, { company_name: "Acme Corp" }, agencyDetails()).output();
    expect(pdf).toContain("Pumpkin Media");
    expect(pdf).toContain("hello@example.com");
    expect(pdf).toContain("+91 90000 00000");
    expect(pdf).toMatch(/Issue date: \S/);
    expect(pdf).toContain("Total: AED 10,000.00");
    expect(pdf).not.toContain("₹");
  });

  it("uses the workspace currency for older invoices with none", () => {
    const pdf = buildInvoicePdf({ invoice_number: "INV-1", items: [], total_amount: 500 }, null, agencyDetails()).output();
    expect(pdf).toContain("Total: INR 500.00");
  });
});
