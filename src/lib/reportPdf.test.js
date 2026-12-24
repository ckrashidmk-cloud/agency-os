import { describe, it, expect, beforeEach } from "vitest";
import { jsPDF } from "jspdf";
import { buildReportPdf } from "./reportPdf";
import { buildReports, periodRange } from "./reports";
import { recordText, usesCharacter } from "@/test/pdfText";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

const range = periodRange("month", { today: "2026-12-24" });
const data = {
  invoices: [{ id: "i1", invoice_number: "INV/2026-27/0001", client_id: "c1", status: "paid", paid_date: "2026-12-10", issue_date: "2026-12-01", currency: "INR", total_amount: 10000, balance_due: 10000, subtotal: 10000 }],
  expenses: Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, amount: 100, category: `cat_${i}`, date_incurred: "2026-12-05" })),
  clients: [{ id: "c1", company_name: "Kochi Foods" }],
};

describe("report PDF", () => {
  it("prints the agency, title, period, rows and totals in rupees, over several pages", () => {
    const [profit] = buildReports(data, range, { today: "2026-12-24" });
    const text = recordText((doc) => buildReportPdf(profit, { agency: { name: "Pumpkin Media", address: "Kochi", gstin: "32ABCDE1234F1Z5" }, range, doc }));
    expect(text).toEqual(expect.arrayContaining([
      "Pumpkin Media", "PROFIT AND LOSS", "Amounts in INR", "Summary", "Income (without tax)", "Net profit", "₹10,000.00", "Total expenses", "₹8,000.00", "GSTIN: 32ABCDE1234F1Z5",
    ]));
    expect(text).toContain("Page 2 of 3");
  });

  it("embeds a font that prints ₹", () => {
    const [profit] = buildReports(data, range, { today: "2026-12-24" });
    const pdf = buildReportPdf(profit, { agency: { name: "Pumpkin Media" }, range, doc: new jsPDF() }).output();
    expect(usesCharacter(pdf, "₹")).toBe(true);
  });
});
