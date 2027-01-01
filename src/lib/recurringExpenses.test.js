import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ store: {}, creates: [], raceOnCreate: false }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  // Like the database: a second Expense for the same item and due date is refused.
  const clash = (data) => Object.entries(mocks.store).some(([key, value]) => key.startsWith("Expense:") && value.id !== data.id
    && data.recurring_expense_id && value.recurring_expense_id === data.recurring_expense_id && value.recurring_period === data.recurring_period);
  const duplicate = () => Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    list: async () => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value),
    create: async (data) => {
      if (mocks.raceOnCreate && name === "Expense") {
        // Another tab saved the same due date a moment earlier, under its own id.
        mocks.store["Expense:other-tab"] = { ...data, id: "other-tab" };
        mocks.raceOnCreate = false;
      }
      if (mocks.store[`${name}:${data.id}`] || clash(data)) throw duplicate();
      mocks.store[`${name}:${data.id}`] = data;
      mocks.creates.push([name, data]);
      return data;
    },
    update: async (id, patch) => {
      const next = { ...mocks.store[`${name}:${id}`], ...patch, id };
      if (name === "Expense" && clash(next)) throw duplicate();
      mocks.store[`${name}:${id}`] = next;
      return next;
    },
    delete: async (id) => { delete mocks.store[`${name}:${id}`]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import {
  AlreadyPaidError, billsDueSoon, comingMonths, dueDates, groupOf, itemFromExpense, itemProblem, itemRecord,
  linkExpense, linkableExpenses, markPaid, overdueBills, paidExpense, pausePatch, resumePatch, salaryEntries,
  salariesNotSetUp, skipPatch, stopPatch, thisMonth, undoPaid, unskipPatch,
} from "./recurringExpenses";
import { periodTotals, reportInputs } from "./reports";
import { sumInBase } from "./money";

const item = (extra = {}) => ({
  id: "r1", name: "Office rent", paid_to: "Landlord", category: "rent", amount: 30000, currency: "INR",
  amount_type: "fixed", repeat: "monthly", first_due_date: "2026-01-31", end_date: "", status: "active",
  tracking_from: "2026-01-01", pauses: [], skipped_periods: [], ...extra,
});
const person = (extra = {}) => ({ key: "user:u1", name: "Asha", active: true, monthly_salary: 40000, currency: "INR", joining_date: "", ...extra });

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.creates = [];
  mocks.raceOnCreate = false;
});

describe("due dates", () => {
  it("day 31 is the month's last day in short months, and the 31st again when the month has one", () => {
    expect(dueDates(item(), "2026-01-01", "2026-05-31")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
    expect(dueDates(item({ first_due_date: "2027-12-31", tracking_from: "2027-01-01" }), "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });

  it("every repeat type", () => {
    const dates = (repeat) => dueDates(item({ repeat, first_due_date: "2026-01-15" }), "2026-01-01", "2027-01-31");
    expect(dates("monthly")).toHaveLength(13);
    expect(dates("every_2_months")).toEqual(["2026-01-15", "2026-03-15", "2026-05-15", "2026-07-15", "2026-09-15", "2026-11-15", "2027-01-15"]);
    expect(dates("quarterly")).toEqual(["2026-01-15", "2026-04-15", "2026-07-15", "2026-10-15", "2027-01-15"]);
    expect(dates("every_6_months")).toEqual(["2026-01-15", "2026-07-15", "2027-01-15"]);
    expect(dates("yearly")).toEqual(["2026-01-15", "2027-01-15"]);
  });

  it("yearly shows only in the month it is due", () => {
    const yearly = item({ repeat: "yearly", first_due_date: "2026-08-10", amount: 12000, category: "software" });
    const { months } = comingMonths({ items: [yearly], count: 12, today: "2027-01-05" });
    const withIt = months.filter((month) => month.total > 0).map((month) => month.month);
    expect(withIt).toEqual(["2027-08"]);
    expect(months.find((month) => month.month === "2027-08").groups.subscriptions).toBe(12000);
  });

  it("works however long ago it started", () => {
    expect(dueDates(item({ first_due_date: "2010-03-31", tracking_from: "2010-01-01" }), "2027-02-01", "2027-02-28")).toEqual(["2027-02-28"]);
  });

  it("stops at the end date", () => {
    expect(dueDates(item({ end_date: "2026-03-15" }), "2026-01-01", "2026-12-31")).toEqual(["2026-01-31", "2026-02-28"]);
  });

  it("dates before the item was added are never listed", () => {
    expect(dueDates(item({ tracking_from: "2026-03-10" }), "2026-01-01", "2026-04-30")).toEqual(["2026-03-31", "2026-04-30"]);
  });
});

describe("pause and stop", () => {
  it("paused: no due dates from the pause on; after resuming, dates in the pause stay left out", () => {
    const paused = { ...item(), ...pausePatch(item(), "2026-03-01") };
    expect(paused.status).toBe("paused");
    expect(dueDates(paused, "2026-01-01", "2026-12-31")).toEqual(["2026-01-31", "2026-02-28"]);
    const resumed = { ...paused, ...resumePatch(paused, "2026-05-15") };
    expect(resumed.status).toBe("active");
    expect(dueDates(resumed, "2026-01-01", "2026-07-31")).toEqual(["2026-01-31", "2026-02-28", "2026-05-31", "2026-06-30", "2026-07-31"]);
  });

  it("stopped: no due dates after it was stopped; earlier unpaid ones stay payable", () => {
    const stopped = { ...item(), ...stopPatch(item(), "2026-04-10") };
    expect(dueDates(stopped, "2026-01-01", "2026-12-31")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    expect(overdueBills([stopped], [], "2026-06-01").map((entry) => entry.period)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("stopping a paused item closes the pause", () => {
    const paused = { ...item(), ...pausePatch(item(), "2026-03-01") };
    const stopped = { ...paused, ...stopPatch(paused, "2026-04-10") };
    expect(stopped.pauses).toEqual([{ from: "2026-03-01", to: "2026-04-10" }]);
  });
});

describe("skip this time", () => {
  it("a skipped date is not to pay, and Undo brings it back", () => {
    const skipped = { ...item(), ...skipPatch(item(), "2026-02-28") };
    expect(overdueBills([skipped], [], "2026-03-05").map((entry) => entry.period)).toEqual(["2026-01-31"]);
    const undone = { ...skipped, ...unskipPatch(skipped, "2026-02-28") };
    expect(overdueBills([undone], [], "2026-03-05").map((entry) => entry.period)).toEqual(["2026-01-31", "2026-02-28"]);
  });
});

describe("reminders", () => {
  it("bills due in 7 days and overdue bills, never paid or skipped ones", () => {
    const items = [item(), item({ id: "r2", name: "Internet", category: "utilities", first_due_date: "2026-01-05", amount: 1500 })];
    const paid = [paidExpense(items[0], "2026-02-28", { date: "2026-02-27", amount: 30000 })];
    expect(billsDueSoon(items, paid, "2026-03-29").map((entry) => `${entry.item.id} ${entry.period}`)).toEqual(["r1 2026-03-31", "r2 2026-04-05"]);
    expect(overdueBills(items, paid, "2026-03-03").map((entry) => `${entry.item.id} ${entry.period}`)).toEqual(["r2 2026-01-05", "r1 2026-01-31", "r2 2026-02-05"]);
  });
});

describe("this month", () => {
  it("to pay, paid and total; earlier overdue bills count as to pay", () => {
    const rent = item();
    const internet = item({ id: "r2", name: "Internet", category: "utilities", first_due_date: "2026-02-05", amount: 1500 });
    const expenses = [paidExpense(internet, "2026-03-05", { date: "2026-03-05", amount: 1620 })];
    const result = thisMonth({ items: [rent, internet], expenses, today: "2026-03-10" });
    expect(result.bills.map((entry) => `${entry.item.id} ${entry.period} ${entry.state}`)).toEqual([
      "r1 2026-01-31 overdue", "r2 2026-02-05 overdue", "r1 2026-02-28 overdue", "r2 2026-03-05 paid", "r1 2026-03-31 upcoming",
    ]);
    // Paid uses the real amount, not the expected one.
    expect(result.paid).toBe(1620);
    expect(result.toPay).toBe(30000 * 3 + 1500);
    expect(result.total).toBe(result.toPay + result.paid);
  });

  it("a bill due last month and paid this month stays visible as paid, counted once", () => {
    // Rent due 31 December, paid on 1 January.
    const rent = item({ first_due_date: "2026-12-31", tracking_from: "2026-12-01" });
    const expenses = [paidExpense(rent, "2026-12-31", { date: "2027-01-01", amount: 30000 })];
    const january = thisMonth({ items: [rent], expenses, today: "2027-01-01" });
    expect(january.bills.map((entry) => `${entry.period} ${entry.state}`)).toEqual(["2026-12-31 paid", "2027-01-31 upcoming"]);
    expect(january.paid).toBe(30000);
    expect(january.toPay).toBe(30000);
    expect(january.total).toBe(60000);
    // The coming months (by due date) do not have it again.
    const coming = comingMonths({ items: [rent], expenses, count: 2, today: "2027-01-01" });
    expect(coming.months.flatMap((month) => month.entries.map((entry) => entry.period))).toEqual(["2027-01-31", "2027-02-28"]);
    // Still there on the last day of the month it was paid; gone the month after.
    expect(thisMonth({ items: [rent], expenses, today: "2027-01-31" }).paid).toBe(30000);
    const february = thisMonth({ items: [rent], expenses, today: "2027-02-01" });
    expect(february.bills.map((entry) => entry.period)).toEqual(["2027-01-31", "2027-02-28"]);
    expect(february.paid).toBe(0);
  });

  it("a bill from last month paid last month is not shown again; unpaid it stays overdue", () => {
    const rent = item({ first_due_date: "2026-12-29", tracking_from: "2026-12-01" });
    const paidInDecember = [paidExpense(rent, "2026-12-29", { date: "2026-12-30", amount: 30000 })];
    expect(thisMonth({ items: [rent], expenses: paidInDecember, today: "2027-01-02" }).bills.map((entry) => entry.period)).toEqual(["2027-01-29"]);
    const unpaid = thisMonth({ items: [rent], expenses: [], today: "2027-01-02" });
    expect(unpaid.bills.map((entry) => `${entry.period} ${entry.state}`)).toEqual(["2026-12-29 overdue", "2027-01-29 upcoming"]);
    expect(unpaid.toPay).toBe(60000);
    expect(unpaid.paid).toBe(0);
  });

  it("a bill from last month skipped this month stays visible as skipped, in no total", () => {
    const rent = item({ first_due_date: "2026-12-29", tracking_from: "2026-12-01" });
    const skipped = { ...rent, ...skipPatch(rent, "2026-12-29", "2027-01-02") };
    expect(skipped.skipped_on).toEqual({ "2026-12-29": "2027-01-02" });
    const january = thisMonth({ items: [skipped], today: "2027-01-02" });
    expect(january.bills.map((entry) => `${entry.period} ${entry.state}`)).toEqual(["2026-12-29 skipped", "2027-01-29 upcoming"]);
    expect(january.toPay).toBe(30000);
    expect(january.paid).toBe(0);
    expect(january.total).toBe(30000);
    expect(january.missing).toEqual([]);
    expect(comingMonths({ items: [skipped], count: 1, today: "2027-01-02" }).months[0].total).toBe(30000);
    // Gone the month after; skipped last month (or before skip dates were kept): not shown.
    expect(thisMonth({ items: [skipped], today: "2027-02-01" }).bills.map((entry) => entry.period)).toEqual(["2027-01-29", "2027-02-28"]);
    const skippedInDecember = { ...rent, ...skipPatch(rent, "2026-12-29", "2026-12-30") };
    expect(thisMonth({ items: [skippedInDecember], today: "2027-01-02" }).bills.map((entry) => entry.period)).toEqual(["2027-01-29"]);
    const oldSkip = { ...rent, skipped_periods: ["2026-12-29"] };
    expect(thisMonth({ items: [oldSkip], today: "2027-01-02" }).bills.map((entry) => entry.period)).toEqual(["2027-01-29"]);
    // Undo takes the date away too, and it is overdue again.
    const undone = { ...skipped, ...unskipPatch(skipped, "2026-12-29") };
    expect(undone.skipped_on).toEqual({});
    expect(thisMonth({ items: [undone], today: "2027-01-02" }).bills.map((entry) => `${entry.period} ${entry.state}`)).toEqual(["2026-12-29 overdue", "2027-01-29 upcoming"]);
  });

  it("an item in another currency without a rate is shown as missing a rate, never added", () => {
    const tool = item({ id: "r3", name: "Design tool", category: "software", currency: "USD", amount: 20, first_due_date: "2026-03-20" });
    const result = thisMonth({ items: [tool], today: "2026-03-10" });
    expect(result.toPay).toBe(0);
    expect(result.missing.map((entry) => entry.item.id)).toEqual(["r3"]);
    const withRate = thisMonth({ items: [{ ...tool, exchange_rate: 85, base_currency: "INR" }], today: "2026-03-10" });
    expect(withRate.toPay).toBe(1700);
    expect(withRate.missing).toEqual([]);
  });
});

describe("salaries (read-only, from Payroll)", () => {
  const payslip = (extra = {}) => ({ id: "payslip-2026-03-user-u1", person_key: "user:u1", person_name: "Asha", month: "2026-03", currency: "INR", status: "approved", base_salary: 40000, extra_pay: 0, bonus: 5000, tds: 1000, payments: [{ id: "p1", amount: 20000 }], ...extra });

  it("a month with a payslip uses its real net pay and what is still to pay, never the monthly salary too", () => {
    const entries = salaryEntries({ people: [person()], payslips: [payslip()], month: "2026-03" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ source: "payslip", amount: 44000, paid: 20000, toPay: 24000 });
  });

  it("later months use each active person's monthly salary; inactive or unpaid people are left out", () => {
    const entries = salaryEntries({ people: [person(), person({ key: "person:p2", name: "Ravi", active: false }), person({ key: "person:p3", name: "Meera", monthly_salary: 0 })], payslips: [payslip()], month: "2026-04" });
    expect(entries.map((entry) => `${entry.name} ${entry.source} ${entry.amount}`)).toEqual(["Asha salary 40000"]);
  });

  it("never counts a salary twice: Payroll expenses are not added to this month", () => {
    const salaryExpense = { id: "payroll-x", category: "payroll", amount: 20000, date_incurred: "2026-03-05", payslip_id: "payslip-2026-03-user-u1", status: "paid" };
    const result = thisMonth({ people: [person()], payslips: [payslip()], expenses: [salaryExpense], today: "2026-03-10" });
    expect(result.paid).toBe(20000);
    expect(result.toPay).toBe(24000);
    expect(result.total).toBe(44000);
  });

  it("each month counts salaries once, in the Salaries group", () => {
    const { months, average } = comingMonths({ people: [person()], payslips: [payslip()], items: [item({ first_due_date: "2026-03-31" })], count: 3, today: "2026-03-10" });
    expect(months.map((month) => month.groups.salaries)).toEqual([44000, 40000, 40000]);
    expect(months.map((month) => month.groups.bills)).toEqual([30000, 30000, 30000]);
    expect(average).toBe(Math.round(((74000 + 70000 + 70000) / 3) * 100) / 100);
  });

  it("says when salaries are not set up", () => {
    expect(salariesNotSetUp([])).toBe(true);
    expect(salariesNotSetUp([person({ monthly_salary: 0 })])).toBe(true);
    expect(salariesNotSetUp([person()])).toBe(false);
  });
});

describe("groups and the Payroll category", () => {
  it("puts categories in the four groups", () => {
    expect(["payroll", "software", "utilities", "rent", "insurance", "travel", "custom thing"].map(groupOf))
      .toEqual(["salaries", "subscriptions", "bills", "bills", "bills", "other", "other"]);
  });

  it("refuses the Payroll category", () => {
    expect(itemProblem({ name: "Salary", category: "payroll", amount: 10, first_due_date: "2026-01-01" })).toMatch(/Payroll/);
    expect(itemFromExpense({ description: "x", category: "payroll", date_incurred: "2026-01-01" }, "2026-01-10").category).toBe("other");
  });
});

describe("Make recurring", () => {
  it("copies an expense's details; the first due date is on or after today", () => {
    const form = itemFromExpense({ description: "Hosting", vendor: "AWS", category: "software", amount: 2500, currency: "INR", date_incurred: "2026-02-31".replace("31", "28"), notes: "card ending 1234" }, "2026-03-10");
    expect(form).toMatchObject({ name: "Hosting", paid_to: "AWS", category: "software", amount: 2500, repeat: "monthly", first_due_date: "2026-03-28", notes: "card ending 1234", status: "active" });
  });
});

describe("changing the amount", () => {
  it("changes unpaid and future dates only, never a past expense", () => {
    const rent = item();
    const expenses = [paidExpense(rent, "2026-01-31", { date: "2026-01-31", amount: 30000 })];
    const raised = { ...rent, ...itemRecord({ ...rent, amount: 35000 }, rent, "2026-02-10") };
    const result = thisMonth({ items: [raised], expenses, today: "2026-02-10" });
    expect(expenses[0].amount).toBe(30000);
    expect(result.bills.find((entry) => entry.period === "2026-02-28").amount).toBe(35000);
    // The edit keeps when it was added, its pauses and its skips.
    expect(raised.tracking_from).toBe("2026-01-01");
  });
});

describe("mark paid", () => {
  it("makes ONE normal Expense linked to the item and due date", async () => {
    const rent = item();
    mocks.store["RecurringExpense:r1"] = rent;
    const expense = await markPaid(rent, "2026-02-28", { date: "2026-03-01", amount: 30000, method: "upi", userId: "admin1" });
    expect(expense).toMatchObject({ id: "recurring-r1-2026-02-28", category: "rent", amount: 30000, date_incurred: "2026-03-01", status: "paid", recurring_expense_id: "r1", recurring_period: "2026-02-28", payment_method: "upi", logged_by: "admin1" });
    expect(mocks.creates.filter(([name]) => name === "Expense")).toHaveLength(1);
  });

  it("refuses a second one for the same due date", async () => {
    const rent = item();
    await markPaid(rent, "2026-02-28", { date: "2026-03-01", amount: 30000 });
    await expect(markPaid(rent, "2026-02-28", { date: "2026-03-02", amount: 30000 })).rejects.toBeInstanceOf(AlreadyPaidError);
    expect(mocks.creates.filter(([name]) => name === "Expense")).toHaveLength(1);
  });

  it("refuses it when another tab paid it at the same moment, and shows that one", async () => {
    mocks.raceOnCreate = true;
    const error = await markPaid(item(), "2026-02-28", { date: "2026-03-01", amount: 30000 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AlreadyPaidError);
    expect(error.expense.id).toBe("other-tab");
  });

  it("links a logged expense instead, and refuses linking a second", async () => {
    const rent = item();
    mocks.store["Expense:e1"] = { id: "e1", description: "Rent", category: "rent", amount: 30000, date_incurred: "2026-02-27" };
    mocks.store["Expense:e2"] = { id: "e2", description: "Rent again", category: "rent", amount: 30000, date_incurred: "2026-02-28" };
    await linkExpense(rent, "2026-02-28", mocks.store["Expense:e1"]);
    expect(mocks.store["Expense:e1"]).toMatchObject({ recurring_expense_id: "r1", recurring_period: "2026-02-28" });
    await expect(linkExpense(rent, "2026-02-28", mocks.store["Expense:e2"])).rejects.toBeInstanceOf(AlreadyPaidError);
    expect(mocks.store["Expense:e2"].recurring_expense_id).toBeUndefined();
  });

  it("only offers unlinked, non-Payroll expenses near the due date", () => {
    const list = [
      { id: "a", category: "rent", date_incurred: "2026-02-20" },
      { id: "b", category: "payroll", date_incurred: "2026-02-28" },
      { id: "c", category: "rent", date_incurred: "2026-02-28", recurring_expense_id: "r9", recurring_period: "2026-02-28" },
      { id: "d", category: "rent", date_incurred: "2025-10-01" },
      { id: "e", category: "rent", date_incurred: "2026-02-27" },
    ];
    expect(linkableExpenses(list, "2026-02-28").map((expense) => expense.id)).toEqual(["e", "a"]);
  });

  it("undo deletes an expense made here, and only unlinks one that was linked", async () => {
    const rent = item();
    const made = await markPaid(rent, "2026-02-28", { date: "2026-03-01", amount: 30000 });
    await undoPaid(rent, "2026-02-28", made);
    expect(mocks.store["Expense:recurring-r1-2026-02-28"]).toBeUndefined();
    mocks.store["Expense:e1"] = { id: "e1", category: "rent", amount: 30000, date_incurred: "2026-03-27", recurring_expense_id: "r1", recurring_period: "2026-03-31" };
    await undoPaid(rent, "2026-03-31", mocks.store["Expense:e1"]);
    expect(mocks.store["Expense:e1"]).toMatchObject({ id: "e1", recurring_expense_id: null, recurring_period: null });
  });
});

describe("money rules", () => {
  it("totals are unchanged until a due date is paid; then only the real expense counts", () => {
    const range = { from: "2026-03-01", to: "2026-03-31" };
    const before = periodTotals(reportInputs({ expenses: [] }), range);
    // A recurring item is not an expense: nothing that counts money reads it.
    const plan = thisMonth({ items: [item()], today: "2026-03-10" });
    expect(plan.toPay).toBeGreaterThan(0);
    expect(periodTotals(reportInputs({ expenses: [] }), range)).toEqual(before);
    const paid = paidExpense(item(), "2026-03-31", { date: "2026-03-31", amount: 31000 });
    expect(sumInBase([paid], "amount").total).toBe(31000);
  });
});
