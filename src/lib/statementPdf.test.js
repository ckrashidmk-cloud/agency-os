import { describe, it, expect, beforeEach } from "vitest";
import { buildStatementPdf } from "./statementPdf";
import { buildStatements } from "./statements";
import { recordText } from "@/test/pdfText";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

const agency = { name: "Pumpkin Media", address: "Kochi", gstin: "32ABCDE1234F1Z5", uaeTrn: "100200300400500" };
const bank = { india_account_name: "Pumpkin Media", india_account_number: "123456", india_ifsc: "HDFC0001234", uae_iban: "AE07 0331 2345 6789 0123 456" };
const invoices = (count, currency = "INR") => Array.from({ length: count }, (_, i) => ({
  id: `i${i}`, invoice_number: `INV/2026-27/${String(i + 1).padStart(4, "0")}`, client_id: "c1", status: "sent", currency,
  issue_date: "2026-11-01", due_date: "2026-11-10", subtotal: 1000, total_amount: 1000, balance_due: 1000, advance_paid: 0,
}));

describe("statement PDF", () => {
  it("prints the client, rows, closing balance, ageing, and the India bank and GSTIN for INR", () => {
    const [statement] = buildStatements({ clientId: "c1", invoices: invoices(2), from: "2026-10-01", to: "2026-12-31" });
    const text = recordText((doc) => buildStatementPdf(statement, { client: { company_name: "Kochi Foods" }, agency, bank, from: "2026-10-01", to: "2026-12-31", doc }));
    expect(text).toEqual(expect.arrayContaining([
      "STATEMENT", "Pumpkin Media", "Kochi Foods", "Opening balance", "Invoice INV/2026-27/0001", "Closing balance", "₹2,000.00",
      "31–60 days overdue", "GSTIN: 32ABCDE1234F1Z5", "Bank details (India)", "IFSC: HDFC0001234",
    ]));
    expect(text.join(" ")).not.toMatch(/IBAN|TRN/);
  });

  it("an AED statement prints the UAE bank and TRN instead", () => {
    const [statement] = buildStatements({ clientId: "c1", invoices: invoices(1, "AED"), from: "2026-10-01", to: "2026-12-31" });
    const text = recordText((doc) => buildStatementPdf(statement, { client: null, agency, bank, from: "2026-10-01", to: "2026-12-31", doc }));
    expect(text).toEqual(expect.arrayContaining(["TRN: 100200300400500", "IBAN: AE07 0331 2345 6789 0123 456"]));
    expect(text.join(" ")).not.toMatch(/IFSC|GSTIN/);
  });

  it("runs over several pages with page numbers", () => {
    const [statement] = buildStatements({ clientId: "c1", invoices: invoices(70), from: "2026-10-01", to: "2026-12-31" });
    const text = recordText((doc) => buildStatementPdf(statement, { agency, from: "2026-10-01", to: "2026-12-31", doc }));
    expect(text.filter((line) => /^Page \d+ of \d+$/.test(line)).length).toBeGreaterThan(1);
  });
});
