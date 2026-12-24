import { describe, it, expect, beforeEach } from "vitest";
import { jsPDF } from "jspdf";
import { buildPayslipPdf } from "./payslipPdf";
import { recordText, usesCharacter } from "@/test/pdfText";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

const slip = {
  id: "s1", payslip_number: "PS/2026-27/0001", person_name: "Anu", month: "2026-12", currency: "INR", joining_date: "2025-06-01", payment_method: "upi",
  base_salary: 30000, extra_pay: 0, bonus: 2000, unpaid_leave_days: 1, leave_deduction: 1000, pf: 1800, tds: 0, other_deductions: 200, other_deductions_note: "Uniform",
  status: "paid", payments: [{ id: "p", date: "2026-12-31", amount: 29000, method: "upi", reference: "UTR9" }],
};
const agency = { name: "Pumpkin Media", address: "Kochi", gstin: "32ABCDE1234F1Z5" };

describe("payslip PDF", () => {
  it("prints the agency, number, earnings, deductions, net pay in words and payments", () => {
    const text = recordText((doc) => buildPayslipPdf(slip, { agency, doc }));
    expect(text).toEqual(expect.arrayContaining([
      "Pumpkin Media", "GSTIN: 32ABCDE1234F1Z5", "PAYSLIP", "PS/2026-27/0001", "Pay for December 2026", "Anu", "Joined: 1 Jun 2025", "Paid by: UPI",
      "Salary", "₹30,000.00", "Bonus", "Unpaid leave", "PF", "Other deductions (Uniform)", "Net pay", "₹29,000.00", "Paid in full",
    ]));
    expect(text.join(" ")).toMatch(/Rupees Twenty[- ]Nine Thousand/i);
    expect(text).not.toContain("ESI"); // empty lines are left out
  });

  it("embeds a font that prints ₹", () => {
    expect(usesCharacter(buildPayslipPdf(slip, { agency, doc: new jsPDF() }).output(), "₹")).toBe(true);
  });
});
