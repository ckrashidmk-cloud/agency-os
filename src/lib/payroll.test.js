import { describe, it, expect, beforeEach } from "vitest";
import {
  advanceBalance, draftPayslip, statutoryOwed, expenseForPayment, leaveSuggestion, payableIn, paymentProblem, payrollPeople,
  payslipFigures, payslipId, payslipProblem, salariesDue, unlinkedPayrollExpenses,
} from "./payroll";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

const users = [
  { id: "u1", full_name: "Anu", role: "user", status: "active", monthly_salary: 30000, joining_date: "2025-06-01", payment_method: "upi" },
  { id: "u2", full_name: "Bilal", role: "admin", status: "active" }, // no salary
  { id: "u3", full_name: "Chitra", role: "user", status: "inactive", monthly_salary: 25000 },
  { id: "c1", full_name: "A customer", role: "customer", status: "active", monthly_salary: 999 },
];
const people = [{ id: "p1", full_name: "Deepa (no login)", monthly_salary: 18000, joining_date: "2026-12-20", active: true }];

describe("people", () => {
  it("lists staff with a login and people without one, never customers", () => {
    const list = payrollPeople(users, people);
    expect(list.map((person) => [person.key, person.name, person.active])).toEqual([
      ["user:u1", "Anu", true], ["user:u2", "Bilal", true], ["user:u3", "Chitra", false], ["person:p1", "Deepa (no login)", true],
    ]);
    expect(list.find((person) => person.key === "user:u1")).toMatchObject({ monthly_salary: 30000, payment_method: "upi", user_id: "u1" });
  });

  it("a month pays active people with a salary who had joined by its end", () => {
    const list = payrollPeople(users, people);
    expect(payableIn(list, "2026-11").map((person) => person.name)).toEqual(["Anu"]);
    expect(payableIn(list, "2026-12").map((person) => person.name)).toEqual(["Anu", "Deepa (no login)"]);
  });
});

describe("payslips", () => {
  const anu = payrollPeople(users, []).find((person) => person.key === "user:u1");

  it("a draft starts from the salary; PF, ESI, professional tax and TDS are 0 until typed", () => {
    const slip = draftPayslip(anu, "2026-12");
    expect(slip).toMatchObject({ id: "payslip-2026-12-user-u1", base_salary: 30000, pf: 0, esi: 0, professional_tax: 0, tds: 0, status: "draft" });
    expect(payslipId("2026-12", "person:p1")).toBe("payslip-2026-12-person-p1");
  });

  it("net pay and status: approved, part paid, paid", () => {
    const slip = { ...draftPayslip(anu, "2026-12"), extra_pay: 2000, bonus: 1000, leave_deduction: 1000, pf: 1800, tds: 200, advance_recovered: 500, status: "approved" };
    expect(payslipFigures(slip)).toMatchObject({ earnings: 33000, deductions: 3500, net: 29500, paid: 0, balance: 29500, status: "approved" });
    expect(payslipFigures({ ...slip, payments: [{ amount: 10000 }] })).toMatchObject({ paid: 10000, balance: 19500, status: "part_paid" });
    expect(payslipFigures({ ...slip, payments: [{ amount: 10000 }, { amount: 19500 }] })).toMatchObject({ balance: 0, status: "paid" });
    expect(payslipFigures({ ...slip, status: "draft" }).status).toBe("draft");
  });

  it("Work out suggests salary ÷ days in the month × days, only for days typed", () => {
    expect(leaveSuggestion({ base_salary: 31000, month: "2026-12", unpaid_leave_days: 2 })).toBe(2000);
    expect(leaveSuggestion({ base_salary: 28000, month: "2027-02", unpaid_leave_days: 1 })).toBe(1000);
    expect(leaveSuggestion({ base_salary: 30000, month: "2026-12", unpaid_leave_days: 0 })).toBe(0);
  });

  it("refuses negative amounts, deductions above pay, too much advance, and other deductions without a note", () => {
    const slip = draftPayslip(anu, "2026-12");
    expect(payslipProblem({ ...slip, bonus: -1 })).toBe("Bonus cannot be below 0.");
    expect(payslipProblem({ ...slip, pf: 40000 })).toMatch(/^Deductions \(₹40,000.00\) are more than the pay \(₹30,000.00\)/);
    expect(payslipProblem({ ...slip, advance_recovered: 6000 }, { advanceLeft: 5000 })).toBe("Only ₹5,000.00 of salary advances is left to recover.");
    expect(payslipProblem({ ...slip, other_deductions: 100 })).toBe("Say what the other deductions are for.");
    expect(payslipProblem({ ...slip, unpaid_leave_days: 32 })).toMatch(/cannot be more than the 31 days in December 2026/);
    expect(payslipProblem(slip)).toBe("");
  });

  it("a payment cannot be more than what is left", () => {
    const slip = { ...draftPayslip(anu, "2026-12"), status: "approved", payments: [{ id: "a", amount: 20000 }] };
    expect(paymentProblem({ amount: 10001, date: "2026-12-31" }, slip)).toBe("Only ₹10,000.00 is left to pay on this payslip.");
    expect(paymentProblem({ amount: 10000, date: "2026-12-31" }, slip)).toBe("");
    expect(paymentProblem({ amount: 30000, date: "2026-12-31" }, slip, { existingId: "a" })).toBe("");
  });
});

describe("advances, expenses and salaries due", () => {
  it("advance balance: given less recovered on approved and paid payslips", () => {
    const advances = [{ person_key: "user:u1", amount: 10000 }, { person_key: "user:u1", amount: 2000 }, { person_key: "user:u9", amount: 500 }];
    const slips = [
      { id: "s1", person_key: "user:u1", advance_recovered: 3000, status: "paid" },
      { id: "s2", person_key: "user:u1", advance_recovered: 1000, status: "draft" },
    ];
    expect(advanceBalance("user:u1", advances, slips)).toEqual({ given: 12000, recovered: 3000, left: 9000 });
    expect(advanceBalance("user:u1", advances, slips, { excludeId: "s1", includeDrafts: true })).toEqual({ given: 12000, recovered: 1000, left: 11000 });
  });

  it("one expense per payment, with a fixed id, dated when paid", () => {
    const slip = { id: "payslip-2026-12-user-u1", person_name: "Anu", month: "2026-12", currency: "INR" };
    expect(expenseForPayment(slip, { id: "pay-1", amount: 5000, date: "2027-01-02" })).toEqual({
      id: "payroll-payslip-2026-12-user-u1-pay-1", category: "payroll", amount: 5000, currency: "INR", date_incurred: "2027-01-02",
      description: "Salary December 2026: Anu", vendor: "Anu", payslip_id: "payslip-2026-12-user-u1", payment_id: "pay-1", status: "paid",
    });
  });

  it("finds Payroll expenses logged that month and not linked yet", () => {
    const expenses = [
      { id: "e1", category: "payroll", date_incurred: "2027-01-05" },
      { id: "e2", category: "payroll", date_incurred: "2027-01-06", payslip_id: "x" },
      { id: "e3", category: "software", date_incurred: "2027-01-06" },
      { id: "e4", category: "payroll", date_incurred: "2026-12-30" },
      { id: "e5", category: "payroll", date_incurred: "2027-01-07", advance_id: "a1" },
      { id: "e6", category: "payroll", date_incurred: "2027-01-08", statutory_type: "pf" },
    ];
    expect(unlinkedPayrollExpenses(expenses, "2027-01").map((expense) => expense.id)).toEqual(["e1"]);
  });

  it("salaries due: approved or part-paid payslips with a balance, plus people last month without one", () => {
    const list = payrollPeople(users, people);
    const payslips = [
      { id: "a", person_key: "user:u1", month: "2026-11", status: "approved", base_salary: 30000 },
      { id: "b", person_key: "user:u1", month: "2026-10", status: "paid", base_salary: 30000, payments: [{ amount: 30000 }] },
    ];
    expect(salariesDue({ payslips, people: list, today: "2026-12-24" })).toMatchObject({ count: 1, missingMonth: "" });
    const due = salariesDue({ payslips: [], people: list, today: "2026-12-24" });
    expect(due).toMatchObject({ count: 1, missingMonth: "2026-11" });
    expect(due.missingPeople.map((person) => person.name)).toEqual(["Anu"]);
  });
});

describe("deducted from salaries, still to be paid to the government", () => {
  it("deducted on approved and paid payslips, less what was paid over", () => {
    const payslips = [
      { id: "a", month: "2026-12", status: "paid", pf: 1800, tds: 500, currency: "INR" },
      { id: "b", month: "2026-12", status: "approved", pf: 1200, professional_tax: 200, currency: "INR" },
      { id: "c", month: "2026-12", status: "draft", pf: 9999, currency: "INR" },
      { id: "d", month: "2026-11", status: "paid", esi: 300, currency: "INR" },
    ];
    const expenses = [{ id: "x", statutory_type: "pf", statutory_month: "2026-12", amount: 1800, currency: "INR" }];
    const owed = statutoryOwed({ payslips, expenses, inMonth: (month) => month === "2026-12" });
    expect(owed.rows.map((row) => [row.label, row.deducted, row.paid, row.left])).toEqual([
      ["PF", 3000, 1800, 1200], ["Professional tax", 200, 0, 200], ["TDS", 500, 0, 500],
    ]);
    expect(owed.left).toBe(1900);
  });
});
