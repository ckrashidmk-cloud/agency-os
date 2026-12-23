import { describe, it, expect, beforeEach } from "vitest";
import { buildProposalPdf } from "./proposalPdf";
import { recordText, usesCharacter } from "@/test/pdfText";

const AGENCY = { name: "Pumpkin Media", email: "hello@example.com", phone: "+91 90000 00000" };
const CLIENT = { company_name: "Acme Corp", contact_person: "Ravi", email: "ravi@acme.test", phone: "+91 98888 00000" };
const PROPOSAL = {
  proposal_number: "PRO-2026-001", title: "2027 desk calendar", issue_date: "2026-12-23", valid_until: "2027-01-07",
  currency: "INR", items: [{ description: "Calendar design", quantity: 1, rate: 10000 }],
  discount_percent: 10, tax_enabled: true, tax_percent: 18, advance_percent: 50,
  scope: "14 pages", not_included: "Printing", terms: "Balance before final files",
};

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

describe("proposal PDF", () => {
  it("prints ₹ with the embedded font", () => {
    const pdf = buildProposalPdf(PROPOSAL, CLIENT, AGENCY).output();
    expect(pdf).toContain("NotoSans");
    expect(usesCharacter(pdf, "₹")).toBe(true);
  });

  it("has the agency, client, items, totals, sections and an acceptance line", () => {
    const texts = recordText((doc) => buildProposalPdf(PROPOSAL, CLIENT, AGENCY, { doc }));
    expect(texts).toEqual(expect.arrayContaining([
      "Pumpkin Media", "hello@example.com", "+91 90000 00000",
      "PROPOSAL", "PRO-2026-001", "Acme Corp", "Ravi", "ravi@acme.test",
      "Calendar design", "₹10,000.00",
      "Discount (10%)", "- ₹1,000.00", "Tax (18%)", "₹1,620.00", "Total", "₹10,620.00", "Advance (50%)", "₹5,310.00",
      "Scope", "14 pages", "Not included", "Printing", "Terms", "Balance before final files",
      "Acceptance", "Name and signature", "Date",
    ]));
    expect(texts.some((text) => text.startsWith("Valid until: "))).toBe(true);
    // Sections left empty are not printed.
    expect(texts).not.toContain("Client provides");
  });

  it("leaves tax out when it is off", () => {
    const texts = recordText((doc) => buildProposalPdf({ ...PROPOSAL, tax_enabled: false, discount_percent: 0 }, CLIENT, AGENCY, { doc }));
    expect(texts.some((text) => text.startsWith("Tax"))).toBe(false);
    expect(texts).toContain("₹10,000.00");
  });
});
