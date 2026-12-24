import { describe, it, expect, beforeEach } from "vitest";
import {
  buildReports, cellValue, clientProfit, dayOf, incomeByClient, periodRange, periodTotals, previousRange,
  profitAndLoss, reportCsv, reportInputs, staffTime, taxAndTds, unpaidByAge,
} from "./reports";
import { incomeForMonth } from "./monthlyTotals";
import { sumOpenBalances } from "./money";
import { buildStatements } from "./statements";
import { formatExpenseCategory } from "./expenseCategories";

const TODAY = "2026-12-24";

const inv = (id, extra = {}) => {
  const total = extra.total_amount ?? 1000;
  return {
    id, invoice_number: `INV/2026-27/${id}`, client_id: "c1", status: "sent", currency: "INR", issue_date: "2026-12-02", due_date: "2026-12-16",
    subtotal: total, discount_amount: 0, taxable_amount: total, taxes: [], tax_amount: 0, total_amount: total, advance_paid: 0, balance_due: total, ...extra,
  };
};
const gst = (id, taxable, extra = {}) => inv(id, {
  subtotal: taxable, taxable_amount: taxable, tax_enabled: true, tax_type: "cgst_sgst", tax_rate: 18,
  taxes: [{ label: "CGST", rate: 9, amount: taxable * 0.09 }, { label: "SGST", rate: 9, amount: taxable * 0.09 }],
  tax_amount: taxable * 0.18, total_amount: taxable * 1.18, balance_due: taxable * 1.18, ...extra,
});
const pay = (id, invoiceId, amount, date, extra = {}) => ({ id, invoice_id: invoiceId, amount, date_received: date, tds_amount: 0, currency: "INR", ...extra });

const clients = [{ id: "c1", company_name: "Kochi Foods" }, { id: "c2", company_name: "Dubai Gold", currency: "AED" }, { id: "c3", company_name: "Trivandrum Tiles" }];
const projects = [{ id: "pr1", client_id: "c1", name: "Rebrand" }, { id: "pr3", client_id: "c3", name: "Site" }];
const tasks = [
  { id: "t1", title: "Logo", project_id: "pr1" }, // client from its project
  { id: "t2", title: "Posts", client_id: "c3" },
  { id: "t3", title: "Admin" }, // no client
];
const users = [
  { id: "u1", full_name: "Anu", monthly_salary: 32000, total_working_hours: 160 }, // 200 an hour
  { id: "u2", full_name: "Bilal", rate_per_hour: 0 }, // no rate
  { id: "u3", full_name: "Chitra", hourly_rate_override: 50, currency: "AED" }, // pay in another currency
];

function sample() {
  const invoices = [
    gst("1", 10000, { issue_date: "2026-11-05", due_date: "2026-11-20" }), // 11,800, overdue 34 days
    inv("2", { client_id: "c3", total_amount: 5000, balance_due: 5000, issue_date: "2026-12-01", due_date: "2026-12-31" }), // not due
    inv("3", { status: "paid", total_amount: 2000, balance_due: 2000, paid_date: "2026-12-10", issue_date: "2026-12-03" }), // older paid, no payments
    inv("4", { client_id: "c2", currency: "AED", total_amount: 1000, balance_due: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR", issue_date: "2026-12-04", due_date: "2026-12-10" }),
    inv("5", { client_id: "c2", currency: "AED", total_amount: 500, balance_due: 500, issue_date: "2026-12-05", due_date: "2026-12-20" }), // no rate
    inv("6", { status: "draft", total_amount: 9999, balance_due: 9999 }),
    inv("7", { invoice_type: "proforma", total_amount: 7777, balance_due: 7777 }),
    inv("8", { status: "cancelled", total_amount: 3333, balance_due: 3333 }),
    inv("9", { is_template: true, total_amount: 4444, balance_due: 4444 }),
    inv("10", { issue_date: "2026-09-01", due_date: "2026-09-10", total_amount: 3000, balance_due: 3000 }), // 105 days overdue
  ];
  const incomeEntries = [
    pay("p1", "1", 5000, "2026-12-08", { client_id: "c1", tds_amount: 1000, receipt_number: "RCT/2026-27/0001" }),
    pay("p2", "4", 300, "2026-12-12", { client_id: "c2", currency: "AED", exchange_rate: 22.5, base_amount: 6750, base_currency: "INR" }),
    pay("p3", "10", 1000, "2026-11-15", { client_id: "c1" }), // last month
    { id: "i1", amount: 2500, date_received: "2026-12-20T10:00:00Z", source: "cash", currency: "INR", client_id: "c3" }, // not linked
    { id: "i2", amount: 400, date_received: "2026-12-21", source: "other", currency: "AED" }, // no rate
  ];
  const expenses = [
    { id: "e1", amount: 3000, category: "software", date_incurred: "2026-12-03", project_id: "pr1" },
    { id: "e2", amount: 1500, category: "travel", date_incurred: "2026-12-15" },
    { id: "e3", amount: 2000, category: "software", date_incurred: "2026-11-15" },
    { id: "e4", amount: 100, category: "travel", currency: "AED", date_incurred: "2026-12-16" }, // no rate
  ];
  const timeLogs = [
    { id: "l1", user_id: "u1", task_id: "t1", date: "2026-12-04", duration_minutes: 120, is_billable: true, start_time: "x", end_time: "y" },
    { id: "l2", user_id: "u1", task_id: "t3", date: "2026-12-05", duration_minutes: 30, is_billable: false, start_time: "x", end_time: "y" },
    { id: "l3", user_id: "u2", task_id: "t2", date: "2026-12-06", duration_minutes: 90, is_billable: true },
    { id: "l4", user_id: "u3", task_id: "t1", date: "2026-12-07", duration_minutes: 60, is_billable: true },
    { id: "l5", user_id: "u1", task_id: "t2", date: "2026-12-24", start_time: "2026-12-24T03:00:00Z" }, // running
    { id: "l6", user_id: "u1", task_id: "t1", date: "2026-11-20", duration_minutes: 600, is_billable: true }, // last month
  ];
  return { invoices, incomeEntries, expenses, timeLogs, tasks, users, clients, projects };
}

const december = () => periodRange("month", { today: TODAY });
const rowNamed = (section, key, name) => section.rows.find((row) => cellValue(row[key]) === name);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
});

describe("periods", () => {
  it("months, quarters and the April–March financial year", () => {
    expect(periodRange("month", { today: TODAY })).toMatchObject({ from: "2026-12-01", to: "2026-12-31", label: "Dec 2026" });
    expect(periodRange("last_month", { today: TODAY })).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange("quarter", { today: TODAY })).toMatchObject({ from: "2026-10-01", to: "2026-12-31", label: "Q3 FY 2026-27 (Oct–Dec 2026)" });
    expect(periodRange("quarter", { today: "2027-02-10" })).toMatchObject({ from: "2027-01-01", to: "2027-03-31", label: "Q4 FY 2026-27 (Jan–Mar 2027)" });
    expect(periodRange("quarter", { today: "2026-05-10" }).label).toMatch(/^Q1 FY 2026-27/);
    expect(periodRange("fy", { today: TODAY })).toMatchObject({ from: "2026-04-01", to: "2027-03-31" });
    expect(periodRange("fy", { today: "2027-03-31" })).toMatchObject({ from: "2026-04-01", to: "2027-03-31" });
    expect(periodRange("fy", { today: "2027-04-01" })).toMatchObject({ from: "2027-04-01", to: "2028-03-31" });
    expect(periodRange("month", { today: "2028-02-10" }).to).toBe("2028-02-29");
    expect(periodRange("custom", { from: "2026-12-10", to: "2026-12-01" })).toBeNull();
  });

  it("compares with the period just before, of the same length", () => {
    expect(previousRange(periodRange("month", { today: "2027-01-05" }))).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(previousRange(periodRange("quarter", { today: TODAY }))).toMatchObject({ from: "2026-07-01", to: "2026-09-30" });
    expect(previousRange(periodRange("quarter", { today: "2027-01-05" }))).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
    expect(previousRange(periodRange("fy", { today: TODAY }))).toMatchObject({ from: "2025-04-01", to: "2026-03-31" });
    expect(previousRange(periodRange("custom", { from: "2026-12-11", to: "2026-12-20" }))).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
  });

  it("reads timestamps in the workspace timezone", () => {
    expect(dayOf("2026-12-24")).toBe("2026-12-24");
    expect(dayOf("2026-11-30T19:00:00Z")).toBe("2026-12-01"); // 00:30 IST
  });
});

describe("the numbers match the other pages", () => {
  it("profit and loss income and tax equal Financials and Targets for the month", () => {
    const data = sample();
    const report = profitAndLoss(reportInputs(data), december(), previousRange(december()));
    const financials = incomeForMonth(data.invoices, data.incomeEntries, "2026-12");
    expect(report.summary.income).toBe(financials.total);
    expect(report.summary.tax).toBe(financials.tax);
    expect(report.summary.received).toBe(financials.received);
    // 5000 + 1000 TDS (tax 18/118 inside it), 300 AED at 22.5, 2000 paid, 2500 cash.
    expect(report.summary.received).toBe(17250);
    expect(report.summary.tds).toBe(1000);
    expect(report.summary.expenses).toBe(4500);
    expect(report.summary.profit).toBe(Math.round((report.summary.income - 4500) * 100) / 100);
  });

  it("the total balance equals the Invoices page's Outstanding", () => {
    const data = sample();
    const report = incomeByClient(reportInputs(data), december(), TODAY);
    expect(report.summary.asOf).toBe(TODAY);
    expect(report.summary.balance).toBe(sumOpenBalances(data.invoices, data.incomeEntries).total);
  });

  it("each client's balance and ageing equal their statement", () => {
    const data = sample();
    const inputs = reportInputs(data);
    const byClient = incomeByClient(inputs, december(), TODAY).byClient;
    const ageing = unpaidByAge(inputs, december(), TODAY);
    const byAge = ageing.sections.find((section) => section.title === "By client");
    for (const [clientId, name] of [["c1", "Kochi Foods"], ["c3", "Trivandrum Tiles"]]) {
      const [statement] = buildStatements({ clientId, invoices: data.invoices, incomeEntries: data.incomeEntries, from: "2026-12-01", to: TODAY });
      expect(byClient[clientId].balance).toBe(statement.closing);
      const row = rowNamed(byAge, "client", name);
      for (const key of ["current", "d1_30", "d31_60", "over60"]) expect(row[key].value).toBe(statement.ageing[key]);
    }
  });

  it("income by client adds up to the profit and loss total", () => {
    const data = sample();
    const inputs = reportInputs(data);
    const clients = incomeByClient(inputs, december(), TODAY);
    expect(clients.summary.received).toBe(periodTotals(inputs, december()).received.value);
  });
});

describe("the reports", () => {
  it("profit and loss: expenses by category, compared with last month", () => {
    const report = profitAndLoss(reportInputs(sample()), december(), previousRange(december()));
    const categories = report.sections.find((section) => section.title === "Expenses by category");
    expect(rowNamed(categories, "line", formatExpenseCategory("software"))).toMatchObject({ current: { value: 3000 }, previous: { value: 2000 }, change: 1000 });
    expect(rowNamed(categories, "line", formatExpenseCategory("travel"))).toMatchObject({ current: { value: 1500 }, previous: { value: 0 }, change: 1500 });
    const summary = report.sections[0];
    expect(rowNamed(summary, "line", "Income (without tax)").previous.value).toBe(1000);
  });

  it("lists records without an exchange rate apart, and leaves them out of totals", () => {
    const report = profitAndLoss(reportInputs(sample()), december(), previousRange(december()));
    const missing = report.sections.find((section) => section.missing);
    expect(missing.title).toBe("Not included: no exchange rate");
    expect(missing.rows.map((row) => row.record.records[0].id).sort()).toEqual(["e4", "i2"]);
    const clients = incomeByClient(reportInputs(sample()), december(), TODAY);
    expect(clients.sections.find((section) => section.missing).rows.map((row) => row.record.records[0].id)).toEqual(expect.arrayContaining(["5", "i2"]));
  });

  it("income by client: billed leaves out drafts, proformas, templates and cancelled invoices", () => {
    const report = incomeByClient(reportInputs(sample()), december(), TODAY);
    const section = report.sections[0];
    expect(rowNamed(section, "client", "Kochi Foods").billed.records.map((row) => row.id)).toEqual(["3"]);
    expect(rowNamed(section, "client", "Dubai Gold").billed.value).toBe(22700);
    expect(rowNamed(section, "client", "Trivandrum Tiles")).toMatchObject({ billed: { value: 5000 }, received: { value: 2500 }, balance: { value: 5000 } });
  });

  it("unpaid by age: not due, 1–30, 31–60 and over 60 days", () => {
    const report = unpaidByAge(reportInputs(sample()), december(), TODAY);
    expect(report.summary).toMatchObject({ current: 5000, d1_30: 15890, d31_60: 5800, over60: 2000 });
  });

  it("client profit: income less linked expenses and staff cost; no rate is never guessed", () => {
    const report = clientProfit(reportInputs(sample()), december());
    const main = report.sections[0];
    const kochi = rowNamed(main, "client", "Kochi Foods");
    expect(kochi.expenses.value).toBe(3000);
    expect(kochi.staff.value).toBe(400); // Anu: 2 h at 200; Chitra's AED pay is not converted
    expect(kochi.note).toBe("Incomplete: no staff cost set for Chitra (1 h)");
    expect(rowNamed(main, "client", "Trivandrum Tiles").note).toBe("Incomplete: no staff cost set for Bilal (1.5 h)");
    const noCost = report.sections.find((section) => section.title === "No staff cost set");
    expect(noCost.rows).toEqual([
      expect.objectContaining({ person: "Bilal", hours: expect.objectContaining({ value: 1.5 }), reason: "No pay or hourly rate set" }),
      expect.objectContaining({ person: "Chitra", hours: expect.objectContaining({ value: 1 }), reason: "Pay is set in AED" }),
    ]);
  });

  it("staff time: billable and non-billable by person and client; running timers left out", () => {
    const report = staffTime(reportInputs(sample()), december());
    expect(report.summary).toEqual({ billable: 4.5, nonBillable: 0.5 });
    const anu = rowNamed(report.sections[0], "person", "Anu");
    expect(anu).toMatchObject({ billable: { value: 2 }, nonBillable: { value: 0.5 }, total: { value: 2.5 } });
    const pairs = report.sections[1].rows.filter((row) => row.person === "Anu").map((row) => [row.client, row.total.value]);
    expect(pairs).toEqual([["Kochi Foods", 2], ["No client", 0.5]]);
  });

  it("tax and TDS: tax by type and rate on invoices issued, tax inside money received, and each TDS", () => {
    const data = sample();
    data.invoices.push(gst("11", 2000, { issue_date: "2026-12-12", tax_type: "igst", taxes: [{ label: "IGST", rate: 18, amount: 360 }] }));
    const report = taxAndTds(reportInputs(data), december());
    const issued = report.sections[0];
    expect(issued.rows.map((row) => [row.tax, row.rate, row.taxable.value, row.amount.value])).toEqual([
      ["IGST", 18, 2000, 360],
      ["No tax", "", 29700, 0],
    ]);
    const received = report.sections[1].rows[0].amount.value;
    expect(received).toBe(incomeForMonth(data.invoices, data.incomeEntries, "2026-12").tax);
    const tds = report.sections.find((section) => section.title === "TDS deducted by clients");
    expect(tds.rows).toEqual([expect.objectContaining({ date: "2026-12-08", client: "Kochi Foods", invoice: "INV/2026-27/1", receipt: "RCT/2026-27/0001" })]);
    expect(tds.total.amount.value).toBe(1000);
  });

  it("a GST invoice issued in the period shows CGST and SGST separately", () => {
    const report = taxAndTds(reportInputs(sample()), periodRange("last_month", { today: TODAY }));
    expect(report.sections[0].rows.map((row) => [row.tax, row.rate, row.taxable.value, row.amount.value])).toEqual([
      ["CGST", 9, 10000, 900],
      ["SGST", 9, 10000, 900],
    ]);
    expect(report.sections[0].total.taxable.value).toBe(10000);
  });
});

describe("CSV", () => {
  it("has plain figures and yyyy-mm-dd dates, and no currency symbols", () => {
    const [profit, , , , , tax] = buildReports(sample(), december(), { today: TODAY });
    const csv = reportCsv(profit, december());
    expect(csv).toContain("Period,2026-12-01,2026-12-31");
    expect(csv).toContain("Expenses,4500.00,2000.00,2500.00");
    expect(csv).not.toMatch(/₹/);
    expect(reportCsv(tax, december())).toContain("2026-12-08,Kochi Foods,INV/2026-27/1,RCT/2026-27/0001,,1000.00");
  });
});

describe("salary deductions owed to the government", () => {
  it("are shown apart from profit, with profit after paying them, in both reports", () => {
    const data = sample();
    data.payslips = [
      { id: "s1", person_name: "Anu", month: "2026-12", status: "paid", currency: "INR", payslip_number: "PS/2026-27/0001", pf: 1800, tds: 700 },
      { id: "s2", person_name: "Anu", month: "2026-11", status: "paid", currency: "INR", pf: 1800 },
    ];
    data.expenses = [...data.expenses, { id: "g1", category: "payroll", amount: 1000, currency: "INR", date_incurred: "2026-12-20", statutory_type: "pf", statutory_month: "2026-12" }];
    const [profit, , , , , tax] = buildReports(data, december(), { today: TODAY });
    expect(profit.summary.owedToGovernment).toBe(1500);
    const apart = profit.sections.find((section) => section.title === "Shown apart from profit");
    expect(rowNamed(apart, "line", "Deducted from salaries, still to be paid to the government")).toMatchObject({ current: { value: 1500 }, previous: { value: 1800 } });
    const after = rowNamed(profit.sections[0], "line", "Net profit after paying what is deducted from salaries");
    expect(after.current.value).toBe(Math.round((profit.summary.profit - 1500) * 100) / 100);
    const owed = tax.sections.find((section) => section.title === "Deducted from salaries, still to be paid to the government");
    expect(owed.rows.map((row) => [row.tax, row.deducted.value, row.paid.value, row.left.value])).toEqual([["PF", 1800, 1000, 800], ["TDS", 700, 0, 700]]);
  });
});

describe("leads report", () => {
  it("by source: added, won, lost, win rate and value won; numbers open the leads behind them", () => {
    const data = sample();
    data.leads = [
      { id: "1", name: "Ravi", source: "instagram", stage: "won", closed_on: "2026-12-10", created_date: "2026-12-01T10:00:00Z" },
      { id: "2", name: "Meera", source: "instagram", stage: "lost", closed_on: "2026-12-11", created_date: "2026-12-02T10:00:00Z", lost_reason: "Budget" },
      { id: "3", name: "Sam", source: "uae", stage: "won", closed_on: "2026-12-12", created_date: "2026-11-02T10:00:00Z" },
    ];
    data.leadValues = [{ lead_id: "1", amount: 30000, currency: "INR" }, { lead_id: "3", amount: 5000, currency: "AED" }];
    const report = buildReports(data, december(), { today: TODAY }).find((item) => item.id === "leads");
    const [bySource, other] = report.sections;
    expect(bySource.rows.map((row) => [row.source, row.added.value, row.won.value, row.lost.value, row.winRate, row.valueWon.value])).toEqual([
      ["Instagram", 2, 1, 1, "50%", 30000],
      ["UAE", 0, 1, 0, "100%", 0],
    ]);
    expect(bySource.total).toMatchObject({ winRate: "66.7%", valueWon: { value: 30000 } });
    expect(bySource.rows[0].won.records).toEqual([expect.objectContaining({ label: "Ravi · Won", to: "/leads?lead=1", amount: 30000 })]);
    expect(other.rows).toEqual([{ lead: "Sam", value: "AED 5000.00" }]);
  });
});
