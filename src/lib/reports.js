// Money reports for admins: profit and loss, income by client, unpaid invoices by
// age, client profit, staff time, and tax and TDS.
//
// Every figure comes from the same functions the other pages use, so the numbers
// always match:
//   income        incomeItems()            (Financials, Targets)
//   expenses      sumInBase()              (Financials)
//   balances      buildStatements()        (Statements; equals the Invoices page's Outstanding)
//   staff cost    calculateHourlyRate()    (Projects)
//   time client   taskClientId()           (Tasks, Time Tracking)
// Amounts are in the workspace currency. Records in another currency without an
// exchange rate are left out of totals and listed in a "Not included" section.
//
// Each report is { id, title, sections }. A section is { title, columns, rows,
// total?, missing? }. A cell is a plain value or { value, records } where records
// are the rows behind the number, for the page to list when it is clicked.
import { addDaysISO, addMonthsISO, currencyCode, formatCurrency, formatDate, todayISO } from "@/lib/format";
import { baseAmountOf, incomeItems, recordCurrency, sumInBase, tdsBaseOf } from "@/lib/money";
import { countsInTotals, displayNumber, financialYear, round2, storedTotals } from "@/lib/invoices";
import { AGEING_BUCKETS, buildStatements } from "@/lib/statements";
import { calculateHourlyRate } from "@/lib/staffRates";
import { taskClientId } from "@/lib/taskClient";
import { isOwnCompany } from "@/lib/ownCompany";
import { formatExpenseCategory } from "@/lib/expenseCategories";
import { monthLabel, statutoryOwed } from "@/lib/payroll";
import { closedOn, leadName, leadStage, leadsBySource, stageLabel } from "@/lib/leads";

// --- Periods -------------------------------------------------------------------

export const PERIODS = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "quarter", label: "This quarter" },
  { value: "fy", label: "This financial year" },
  { value: "custom", label: "Custom dates" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lastDay = (month) => addDaysISO(`${addMonthsISO(month, 1)}-01`, -1);
const monthName = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const dayNumber = (iso) => {
  const [y, m, d] = String(iso).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};

function monthsRange(kind, firstMonth, count) {
  const lastMonth = addMonthsISO(firstMonth, count - 1);
  const from = `${firstMonth}-01`;
  const to = lastDay(lastMonth);
  if (count === 1) return { kind, from, to, label: monthName(firstMonth) };
  if (count === 12) return { kind, from, to, label: `FY ${financialYear(from)} (Apr ${from.slice(0, 4)} – Mar ${to.slice(0, 4)})` };
  // Quarters of the April–March financial year: Q1 is April to June.
  const quarter = Math.floor(((Number(firstMonth.slice(5, 7)) + 8) % 12) / 3) + 1;
  return { kind, from, to, label: `Q${quarter} FY ${financialYear(from)} (${MONTHS[Number(firstMonth.slice(5, 7)) - 1]}–${monthName(lastMonth)})` };
}

/**
 * The dates of a period, in the workspace timezone.
 * @returns {{ kind, from, to, label }} or null for a custom range that is not valid.
 */
/** The periods the time and task reports offer (no quarters or financial years). */
export const TIME_PERIODS = PERIODS.filter((item) => ["today", "yesterday", "week", "month", "last_month", "custom"].includes(item.value));

/** Monday of the week of a day (weeks run Monday to Sunday). */
export function weekStart(iso) {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay() || 7;
  return addDaysISO(iso, 1 - day);
}

export function periodRange(kind, { today = todayISO(), from, to } = {}) {
  const month = today.slice(0, 7);
  if (kind === "today") return { kind, from: today, to: today, label: `Today, ${formatDate(today)}` };
  if (kind === "yesterday") { const day = addDaysISO(today, -1); return { kind, from: day, to: day, label: `Yesterday, ${formatDate(day)}` }; }
  if (kind === "week") { const start = weekStart(today); const end = addDaysISO(start, 6); return { kind, from: start, to: end, label: `This week, ${formatDate(start)} – ${formatDate(end)}` }; }
  if (kind === "last_month") return monthsRange(kind, addMonthsISO(month, -1), 1);
  if (kind === "quarter") {
    const index = Number(month.slice(5, 7)) - 1;
    return monthsRange(kind, `${month.slice(0, 4)}-${String(index - (index % 3) + 1).padStart(2, "0")}`, 3);
  }
  if (kind === "fy") {
    const start = Number(financialYear(today).slice(0, 4));
    return monthsRange(kind, `${start}-04`, 12);
  }
  if (kind === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(to || "") || from > to) return null;
    return { kind, from, to, label: `${formatDate(from)} – ${formatDate(to)}` };
  }
  return monthsRange("month", month, 1);
}

/** The period just before, of the same kind (a custom range: the same number of days). */
export function previousRange(range) {
  if (!range) return null;
  const firstMonth = range.from.slice(0, 7);
  if (range.kind === "month" || range.kind === "last_month") return monthsRange(range.kind, addMonthsISO(firstMonth, -1), 1);
  if (range.kind === "quarter") return monthsRange(range.kind, addMonthsISO(firstMonth, -3), 3);
  if (range.kind === "fy") return monthsRange(range.kind, addMonthsISO(firstMonth, -12), 12);
  if (range.kind === "today" || range.kind === "yesterday") { const day = addDaysISO(range.from, -1); return { kind: "custom", from: day, to: day, label: formatDate(day) }; }
  if (range.kind === "week") { const start = addDaysISO(range.from, -7); return { kind: "custom", from: start, to: addDaysISO(start, 6), label: `${formatDate(start)} – ${formatDate(addDaysISO(start, 6))}` }; }
  const days = dayNumber(range.to) - dayNumber(range.from);
  const to = addDaysISO(range.from, -1);
  const from = addDaysISO(to, -days);
  return { kind: "custom", from, to, label: `${formatDate(from)} – ${formatDate(to)}` };
}

/** The day ("yyyy-MM-dd") of a date or timestamp; timestamps are read in the workspace timezone. */
export function dayOf(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/^\d{4}-\d{2}$/.test(value)) return `${value}-01`;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : todayISO(date);
}

export const within = (value, range) => {
  const day = dayOf(value);
  return Boolean(day) && day >= range.from && day <= range.to;
};
const add = (values) => round2(values.reduce((sum, value) => sum + (Number(value) || 0), 0));
const cell = (value, records = []) => ({ value: round2(value), records });

// --- What is behind each number --------------------------------------------------

const clientName = (clientMap, id) => (id ? clientMap[id]?.company_name || clientMap[id]?.name || "Unknown client" : "No client");

function invoiceRow(invoice, clientMap, amount = Number(invoice.total_amount) || 0, base = baseAmountOf(invoice, "total_amount")) {
  return {
    kind: "Invoice",
    id: invoice.id,
    date: dayOf(invoice.issue_date || invoice.sent_date || invoice.created_date),
    label: `${displayNumber(invoice)} · ${clientName(clientMap, invoice.client_id)}`,
    amount: round2(amount),
    currency: recordCurrency(invoice),
    base: base == null ? null : round2(base),
    to: `/invoices/${invoice.id}`,
  };
}

function incomeRow(item, clientMap, invoicesById) {
  const record = item.record;
  if (item.kind === "invoice") return { ...invoiceRow(record, clientMap, storedTotals(record).balance, item.base), kind: "Invoice paid", date: dayOf(item.date) };
  const invoice = record.invoice_id ? invoicesById.get(record.invoice_id) : null;
  const what = invoice ? `Payment for ${displayNumber(invoice)}` : record.description || record.source_label || "Income";
  return {
    kind: invoice ? "Payment" : "Income",
    id: record.id,
    date: dayOf(record.date_received),
    label: `${what} · ${clientName(clientMap, record.client_id || invoice?.client_id)}${record.receipt_number ? ` · ${record.receipt_number}` : ""}`,
    amount: round2((Number(record.amount) || 0) + (Number(record.tds_amount) || 0)),
    currency: recordCurrency(record),
    base: item.base,
    to: invoice ? `/invoices/${invoice.id}` : "/financials",
  };
}

function expenseRow(expense, base = baseAmountOf(expense, "amount")) {
  return {
    kind: "Expense",
    id: expense.id,
    date: dayOf(expense.date_incurred),
    label: `${expense.description || expense.title || formatExpenseCategory(expense.category || "other")}${expense.vendor ? ` · ${expense.vendor}` : ""}`,
    amount: round2(Number(expense.amount) || 0),
    currency: recordCurrency(expense),
    base: base == null ? null : round2(base),
    to: "/financials",
  };
}

function timeRow(log, task, userName, cost = null) {
  return {
    kind: log.is_billable ? "Billable time" : "Non-billable time",
    id: log.id,
    date: logDay(log),
    label: `${userName} · ${task?.title || "No task"}`,
    hours: hoursOf(log),
    base: cost == null ? null : round2(cost),
    to: `/time?edit=${log.id}`,
  };
}

/** The "Not included" section: records in another currency without a rate. */
function missingSection(rows) {
  if (!rows.length) return null;
  return {
    title: "Not included: no exchange rate",
    missing: true,
    columns: [
      { key: "record", label: "Record" },
      { key: "date", label: "Date", type: "date" },
      { key: "currency", label: "Currency" },
      { key: "amount", label: "Amount", type: "number" },
    ],
    rows: rows.map((row) => ({ record: { value: `${row.kind}: ${row.label}`, records: [row] }, date: row.date, currency: row.currency, amount: row.amount })),
  };
}

// --- The shared inputs -----------------------------------------------------------

/**
 * Everything the reports read, worked out once.
 * @param {{ invoices, incomeEntries, expenses, timeLogs, tasks, users, clients, projects }} data
 */
export function reportInputs({ invoices = [], incomeEntries = [], expenses = [], timeLogs = [], tasks = [], users = [], clients = [], projects = [], payslips = [] }) {
  const real = invoices.filter(countsInTotals);
  // The same call as Financials and Targets: paid invoices plus logged income,
  // a linked invoice counted once, tax kept apart, TDS counted as income.
  const income = incomeItems(real.filter((invoice) => invoice.status === "paid"), incomeEntries, undefined, { invoices: real });
  const invoicesById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const map = (list) => Object.fromEntries(list.map((item) => [item.id, item]));
  return {
    invoices: real,
    incomeEntries,
    expenses,
    timeLogs,
    payslips,
    income,
    invoicesById,
    clientMap: map(clients),
    projectMap: map(projects),
    taskMap: map(tasks),
    userMap: map(users),
  };
}

const itemClient = (item, inputs) => item.record.client_id || inputs.invoicesById.get(item.record.invoice_id)?.client_id || "";
const expenseClient = (expense, inputs) => expense.client_id || inputs.projectMap[expense.project_id]?.client_id || "";
const incomeItemDay = (item) => dayOf(item.date);
const invoiceDay = (invoice) => dayOf(invoice.issue_date || invoice.sent_date || invoice.created_date);
const isIssued = (invoice) => !["draft", "cancelled", "", undefined, null].includes(invoice.status);

function missingIncomeRows(inputs, range) {
  const { clientMap, invoicesById } = inputs;
  return [
    ...inputs.income.missingInvoices.filter((invoice) => within(invoice.paid_date || invoice.updated_date || invoice.created_date, range)).map((invoice) => ({ ...invoiceRow(invoice, clientMap), kind: "Paid invoice" })),
    ...inputs.income.missingIncome.filter((entry) => within(entry.date_received, range)).map((entry) => incomeRow({ kind: "income", record: entry, base: null }, clientMap, invoicesById)),
  ];
}

// --- 1. Profit and loss ------------------------------------------------------------

/** Income, tax, TDS and expenses in a period, as Financials counts them. */
export function periodTotals(inputs, range) {
  const items = inputs.income.items.filter((item) => within(item.date, range));
  const rows = items.map((item) => incomeRow(item, inputs.clientMap, inputs.invoicesById));
  const expenses = inputs.expenses.filter((expense) => within(expense.date_incurred, range));
  const categories = new Map();
  const missingExpenses = [];
  for (const expense of expenses) {
    const base = baseAmountOf(expense, "amount");
    if (base == null) { missingExpenses.push(expenseRow(expense, null)); continue; }
    const key = expense.category || "other";
    if (!categories.has(key)) categories.set(key, { total: 0, records: [] });
    const entry = categories.get(key);
    entry.total += base;
    entry.records.push(expenseRow(expense, base));
  }
  const owed = owedInPeriod(inputs, range);
  return {
    owed,
    income: cell(add(items.map((item) => item.net)), rows),
    received: cell(add(items.map((item) => item.base)), rows),
    tax: cell(add(items.map((item) => item.tax)), rows.filter((_, index) => items[index].tax > 0)),
    tds: cell(add(items.map((item) => item.tds || 0)), rows.filter((_, index) => (items[index].tds || 0) > 0)),
    expenses: cell(sumInBase(expenses, "amount").total, [...categories.values()].flatMap((entry) => entry.records)),
    categories,
    missing: [...missingIncomeRows(inputs, range), ...missingExpenses],
  };
}

// --- Deducted from salaries, still to be paid to the government --------------------

/** A payroll month counts in a period when it starts inside it. */
const monthIn = (range) => (month) => /^\d{4}-\d{2}$/.test(month || "") && `${month}-01` >= range.from && `${month}-01` <= range.to;

function owedInPeriod(inputs, range) {
  const owed = statutoryOwed({ payslips: inputs.payslips, expenses: inputs.expenses, inMonth: monthIn(range) });
  const rows = owed.rows.map((row) => ({
    ...row,
    records: [
      ...row.payslips.map((slip) => ({ kind: `${row.label} deducted`, id: slip.id, date: `${slip.month}-01`, label: `${slip.payslip_number || "Payslip"} · ${slip.person_name} · ${monthLabel(slip.month)}`, amount: round2(Number(slip[row.key]) || 0), currency: slip.currency || currencyCode(), base: round2(Number(slip[row.key]) || 0), to: `/payroll?month=${slip.month}` })),
      ...row.payments.map((expense) => ({ ...expenseRow(expense), kind: `${row.label} paid to the government`, base: -round2(Number(expense.amount) || 0), to: "/payroll?tab=government" })),
    ],
  }));
  return { left: owed.left, rows, value: owed.left, records: rows.flatMap((row) => row.records) };
}

const MONEY = "money";
const compareColumns = (first, current, previous) => [
  { key: "line", label: first },
  { key: "current", label: current.label, type: MONEY },
  { key: "previous", label: previous.label, type: MONEY },
  { key: "change", label: "Change", type: MONEY },
];
const compareRow = (line, now, before) => ({ line, current: now, previous: before, change: round2((now?.value || 0) - (before?.value || 0)) });

export function profitAndLoss(inputs, range, previous) {
  const now = periodTotals(inputs, range);
  const before = periodTotals(inputs, previous);
  const profit = (totals) => cell(totals.income.value - totals.expenses.value, [...totals.income.records, ...totals.expenses.records]);
  const keys = [...new Set([...now.categories.keys(), ...before.categories.keys()])].sort((a, b) => (now.categories.get(b)?.total || 0) - (now.categories.get(a)?.total || 0));
  const category = (totals, key) => { const entry = totals.categories.get(key); return cell(entry?.total || 0, entry?.records || []); };
  return {
    id: "profit",
    title: "Profit and loss",
    summary: { income: now.income.value, expenses: now.expenses.value, profit: round2(now.income.value - now.expenses.value), tax: now.tax.value, tds: now.tds.value, received: now.received.value, owedToGovernment: now.owed.left },
    sections: [
      {
        title: "Summary",
        columns: compareColumns("", range, previous),
        rows: [
          compareRow("Income (without tax)", now.income, before.income),
          compareRow("Expenses", now.expenses, before.expenses),
          compareRow("Net profit", profit(now), profit(before)),
          ...(now.owed.left || before.owed.left ? [compareRow(
            "Net profit after paying what is deducted from salaries",
            cell(now.income.value - now.expenses.value - now.owed.left, now.owed.records),
            cell(before.income.value - before.expenses.value - before.owed.left, before.owed.records),
          )] : []),
        ],
        note: "Income includes TDS deducted by clients. Tax is collected for the government, so it is not income or profit. Salary expenses are the advances given and the net pay paid; PF, ESI, professional tax and TDS deducted from salaries become expenses when paid to the government.",
      },
      {
        title: "Shown apart from profit",
        columns: compareColumns("", range, previous),
        rows: [
          compareRow("Tax collected (inside money received)", now.tax, before.tax),
          compareRow("TDS deducted by clients (part of income)", now.tds, before.tds),
          compareRow("Money received, with tax", now.received, before.received),
          compareRow("Deducted from salaries, still to be paid to the government", cell(now.owed.left, now.owed.records), cell(before.owed.left, before.owed.records)),
        ],
      },
      {
        title: "Expenses by category",
        columns: compareColumns("Category", range, previous),
        rows: keys.map((key) => compareRow(formatExpenseCategory(key), category(now, key), category(before, key))),
        total: compareRow("Total expenses", now.expenses, before.expenses),
        empty: "No expenses in either period.",
      },
      missingSection(now.missing),
    ].filter(Boolean),
  };
}

// --- Open balances (Statements) ---------------------------------------------------------

/**
 * Open invoice balances on a date, from the client statements, in the workspace
 * currency. Each open invoice keeps its statement bucket.
 * @returns {{ open: { invoice, clientId, balance, base, bucket, days_overdue }[], missing: object[] }}
 */
export function openBalances(inputs, asOf) {
  const open = [];
  const missing = [];
  // One statement per client (including invoices without one), as Statements makes them.
  const clientIds = new Set(inputs.invoices.map((invoice) => invoice.client_id));
  for (const clientId of clientIds) {
    for (const statement of buildStatements({ clientId, invoices: inputs.invoices, incomeEntries: inputs.incomeEntries, from: asOf, to: asOf })) {
      for (const item of statement.open) {
        const baseTotal = baseAmountOf(item.invoice, "total_amount");
        const total = Number(item.invoice.total_amount) || 0;
        if (baseTotal == null) { missing.push({ ...invoiceRow(item.invoice, inputs.clientMap, item.balance, null), kind: "Unpaid invoice" }); continue; }
        const base = total > 0 ? round2(item.balance * (baseTotal / total)) : item.balance;
        open.push({ invoice: item.invoice, clientId: clientId || "", balance: item.balance, base, bucket: item.bucket, days_overdue: item.days_overdue, row: { ...invoiceRow(item.invoice, inputs.clientMap, item.balance, base), kind: "Unpaid invoice", label: `${displayNumber(item.invoice)} · ${clientName(inputs.clientMap, clientId)} · due ${item.due_date ? formatDate(item.due_date) : "—"}` } });
      }
    }
  }
  return { open, missing };
}

/** Balances are worked out on the end date, or today if the period has not ended. */
export const balanceDate = (range, today = todayISO()) => (range.to < today ? range.to : today);

// --- 2. Income by client ------------------------------------------------------------

export function incomeByClient(inputs, range, today = todayISO()) {
  const asOf = balanceDate(range, today);
  const rows = new Map();
  const row = (clientId) => {
    if (!rows.has(clientId)) rows.set(clientId, { clientId, billed: [], billedBase: 0, received: [], receivedBase: 0, balance: [], balanceBase: 0 });
    return rows.get(clientId);
  };
  const missing = [];
  // Billed: what each invoice issued in the period asks for, as on the statement.
  for (const invoice of inputs.invoices.filter((item) => isIssued(item) && within(invoiceDay(item), range))) {
    const payable = storedTotals(invoice).balance;
    const baseTotal = baseAmountOf(invoice, "total_amount");
    const total = Number(invoice.total_amount) || 0;
    if (baseTotal == null) { missing.push(invoiceRow(invoice, inputs.clientMap, payable, null)); continue; }
    const base = total > 0 ? round2(payable * (baseTotal / total)) : payable;
    const entry = row(invoice.client_id || "");
    entry.billed.push(invoiceRow(invoice, inputs.clientMap, payable, base));
    entry.billedBase += base;
  }
  // Received: payments and TDS in the period, and older invoices marked paid.
  for (const item of inputs.income.items.filter((income) => within(income.date, range))) {
    const entry = row(itemClient(item, inputs));
    entry.received.push(incomeRow(item, inputs.clientMap, inputs.invoicesById));
    entry.receivedBase += item.base;
  }
  const balances = openBalances(inputs, asOf);
  for (const item of balances.open) {
    const entry = row(item.clientId);
    entry.balance.push(item.row);
    entry.balanceBase += item.base;
  }
  const list = [...rows.values()].sort((a, b) => b.billedBase - a.billedBase || b.receivedBase - a.receivedBase || clientName(inputs.clientMap, a.clientId).localeCompare(clientName(inputs.clientMap, b.clientId)));
  const all = (key) => list.flatMap((entry) => entry[key]);
  const sum = (key) => add(list.map((entry) => entry[`${key}Base`]));
  return {
    id: "clients",
    title: "Income by client",
    summary: { billed: sum("billed"), received: sum("received"), balance: sum("balance"), asOf },
    byClient: Object.fromEntries(list.map((entry) => [entry.clientId, { billed: round2(entry.billedBase), received: round2(entry.receivedBase), balance: round2(entry.balanceBase) }])),
    sections: [
      {
        title: `Billed and received in the period; balance on ${formatDate(asOf)}`,
        columns: [
          { key: "client", label: "Client" },
          { key: "billed", label: "Billed", type: MONEY },
          { key: "received", label: "Received", type: MONEY },
          { key: "balance", label: "Balance", type: MONEY },
        ],
        rows: list.map((entry) => ({
          client: clientName(inputs.clientMap, entry.clientId),
          billed: cell(entry.billedBase, entry.billed),
          received: cell(entry.receivedBase, entry.received),
          balance: cell(entry.balanceBase, entry.balance),
        })),
        total: { client: "Total", billed: cell(sum("billed"), all("billed")), received: cell(sum("received"), all("received")), balance: cell(sum("balance"), all("balance")) },
        note: "Billed leaves out drafts, proformas and cancelled invoices. Received includes TDS deducted by clients, and tax.",
        empty: "Nothing billed, received or owed.",
      },
      missingSection([...missing, ...missingIncomeRows(inputs, range), ...balances.missing]),
    ].filter(Boolean),
  };
}

// --- 3. Unpaid invoices by age -----------------------------------------------------------

export function unpaidByAge(inputs, range, today = todayISO()) {
  const asOf = balanceDate(range, today);
  const { open, missing } = openBalances(inputs, asOf);
  const bucketCell = (items, key) => {
    const chosen = items.filter((item) => item.bucket === key);
    return cell(add(chosen.map((item) => item.base)), chosen.map((item) => item.row));
  };
  const byClient = new Map();
  for (const item of open) {
    if (!byClient.has(item.clientId)) byClient.set(item.clientId, []);
    byClient.get(item.clientId).push(item);
  }
  const clientRows = [...byClient.entries()]
    .map(([clientId, items]) => ({
      client: clientName(inputs.clientMap, clientId),
      ...Object.fromEntries(AGEING_BUCKETS.map(({ key }) => [key, bucketCell(items, key)])),
      total: cell(add(items.map((item) => item.base)), items.map((item) => item.row)),
    }))
    .sort((a, b) => b.total.value - a.total.value);
  const totals = Object.fromEntries(AGEING_BUCKETS.map(({ key }) => [key, bucketCell(open, key)]));
  return {
    id: "ageing",
    title: "Unpaid invoices by age",
    summary: { asOf, ...Object.fromEntries(AGEING_BUCKETS.map(({ key }) => [key, totals[key].value])), total: add(open.map((item) => item.base)) },
    sections: [
      {
        title: `Totals on ${formatDate(asOf)}`,
        columns: [{ key: "bucket", label: "Age" }, { key: "amount", label: "Amount", type: MONEY }],
        rows: AGEING_BUCKETS.map(({ key, label }) => ({ bucket: label, amount: totals[key] })),
        total: { bucket: "Total unpaid", amount: cell(add(open.map((item) => item.base)), open.map((item) => item.row)) },
      },
      {
        title: "By client",
        columns: [
          { key: "client", label: "Client" },
          ...AGEING_BUCKETS.map(({ key, label }) => ({ key, label: label.replace(" overdue", ""), type: MONEY })),
          { key: "total", label: "Total", type: MONEY },
        ],
        rows: clientRows,
        empty: "No unpaid invoices.",
      },
      missingSection(missing),
    ].filter(Boolean),
  };
}

// --- Time ----------------------------------------------------------------------

/** The day a time entry counts on: its date, as Time Tracking shows it. */
export const logDay = (log) => dayOf(log.date || log.start_time || log.created_date);
const hoursOf = (log) => round2((Number(log.duration_minutes) || 0) / 60);
/** A running timer has started and not stopped; it is not counted until it stops. */
export const isRunning = (log) => Boolean(log.start_time) && !log.end_time;
const userName = (user) => user?.full_name || user?.email || "Unknown person";

/** Stopped time entries with hours, on a day in the range: what every time report counts. */
export function finishedLogs(inputs, range) {
  return inputs.timeLogs.filter((log) => !isRunning(log) && Number(log.duration_minutes) > 0 && within(logDay(log), range));
}

/** A person's hourly cost in the workspace currency, or why there is none. */
export function staffRate(user, workspace = currencyCode()) {
  if (!user) return { rate: null, reason: "Not found" };
  const data = user.data || user;
  if (data.currency && data.currency !== workspace) return { rate: null, reason: `Pay is set in ${data.currency}` };
  const rate = calculateHourlyRate(user);
  return rate > 0 ? { rate } : { rate: null, reason: "No pay or hourly rate set" };
}

// --- 4. Client profit -----------------------------------------------------------------

export function clientProfit(inputs, range) {
  const rows = new Map();
  const row = (clientId) => {
    if (!rows.has(clientId)) rows.set(clientId, { clientId, income: [], incomeBase: 0, expenses: [], expensesBase: 0, staff: [], staffBase: 0, noCost: new Map(), minutes: 0 });
    return rows.get(clientId);
  };
  for (const item of inputs.income.items.filter((income) => within(income.date, range))) {
    const entry = row(itemClient(item, inputs));
    entry.income.push(incomeRow(item, inputs.clientMap, inputs.invoicesById));
    entry.incomeBase += item.net;
  }
  const missingExpenses = [];
  for (const expense of inputs.expenses.filter((item) => within(item.date_incurred, range))) {
    const clientId = expenseClient(expense, inputs);
    if (!clientId) continue; // Only expenses linked to a client's project count here.
    const base = baseAmountOf(expense, "amount");
    if (base == null) { missingExpenses.push(expenseRow(expense, null)); continue; }
    const entry = row(clientId);
    entry.expenses.push(expenseRow(expense, base));
    entry.expensesBase += base;
  }
  const noCostPeople = new Map();
  for (const log of finishedLogs(inputs, range)) {
    const task = inputs.taskMap[log.task_id];
    const clientId = taskClientId(task, inputs.projectMap);
    const user = inputs.userMap[log.user_id];
    const { rate, reason } = staffRate(user);
    const entry = row(clientId);
    entry.minutes += Math.round(Number(log.duration_minutes) || 0);
    if (rate == null) {
      // Never guessed: the hours are shown, and the profit is marked incomplete.
      const name = userName(user);
      const hours = round2((entry.noCost.get(name) || 0) + hoursOf(log));
      entry.noCost.set(name, hours);
      const person = noCostPeople.get(log.user_id) || { name, reason, hours: 0, records: [] };
      person.hours = round2(person.hours + hoursOf(log));
      person.records.push(timeRow(log, task, name));
      noCostPeople.set(log.user_id, person);
      continue;
    }
    const cost = hoursOf(log) * rate;
    entry.staff.push(timeRow(log, task, userName(user), cost));
    entry.staffBase += cost;
  }
  const all = [...rows.values()]
    .map((entry) => ({ ...entry, profit: round2(entry.incomeBase - entry.expensesBase - entry.staffBase) }))
    .sort((a, b) => b.profit - a.profit);
  // Our own company is work for the agency itself, not a client: it gets its own section.
  const own = (entry) => isOwnCompany(inputs.clientMap[entry.clientId]);
  const list = all.filter((entry) => !own(entry));
  const ownList = all.filter(own);
  const columns = [
    { key: "client", label: "Client" },
    { key: "income", label: "Income (without tax)", type: MONEY },
    { key: "expenses", label: "Linked expenses", type: MONEY },
    { key: "staff", label: "Staff cost", type: MONEY },
    { key: "profit", label: "Profit", type: MONEY },
    { key: "note", label: "Note" },
  ];
  const shape = (entry) => ({
    // Not printed: for "Worth it?", which reads these same rows.
    clientId: entry.clientId,
    minutes: entry.minutes,
    client: clientName(inputs.clientMap, entry.clientId),
    income: cell(entry.incomeBase, entry.income),
    expenses: cell(entry.expensesBase, entry.expenses),
    staff: cell(entry.staffBase, entry.staff),
    profit: cell(entry.profit, [...entry.income, ...entry.expenses, ...entry.staff]),
    note: entry.noCost.size
      ? `Incomplete: no staff cost set for ${[...entry.noCost].map(([name, hours]) => `${name} (${hours} h)`).join(", ")}`
      : "",
  });
  return {
    id: "client-profit",
    title: "Client profit",
    sections: [
      {
        key: "clients",
        title: "Income less linked expenses and staff time cost",
        columns,
        rows: list.map(shape),
        note: "Linked expenses are expenses on a project of that client. Staff cost is hours times each person's hourly rate, as on Projects.",
        empty: "No income, linked expenses or time in this period.",
      },
      ownList.length ? {
        key: "own",
        title: "Our own company",
        columns,
        rows: ownList.map(shape),
        note: "Work for the agency itself. It is not a client, so it is kept apart from the list above.",
      } : null,
      noCostPeople.size ? {
        title: "No staff cost set",
        warning: true,
        columns: [{ key: "person", label: "Person" }, { key: "hours", label: "Hours", type: "hours" }, { key: "reason", label: "Why" }],
        rows: [...noCostPeople.values()].map((person) => ({ person: person.name, hours: { value: person.hours, records: person.records }, reason: person.reason })),
        note: "Their time is not costed. Set their pay or hourly rate in the workspace currency on Staff.",
      } : null,
      missingSection([...missingIncomeRows(inputs, range), ...missingExpenses]),
    ].filter(Boolean),
  };
}

// --- 5. Staff time -------------------------------------------------------------------

export function staffTime(inputs, range) {
  const people = new Map();
  const pairs = new Map();
  const bump = (map, key, base, log, task, name) => {
    if (!map.has(key)) map.set(key, { ...base, billable: [], nonBillable: [] });
    map.get(key)[log.is_billable ? "billable" : "nonBillable"].push(timeRow(log, task, name));
  };
  for (const log of finishedLogs(inputs, range)) {
    const task = inputs.taskMap[log.task_id];
    const clientId = taskClientId(task, inputs.projectMap);
    const name = userName(inputs.userMap[log.user_id]);
    bump(people, log.user_id || "", { person: name }, log, task, name);
    bump(pairs, `${log.user_id || ""}|${clientId}`, { person: name, client: clientName(inputs.clientMap, clientId) }, log, task, name);
  }
  const hours = (records) => ({ value: add(records.map((record) => record.hours)), records });
  const shape = (entry) => ({
    ...entry,
    billable: hours(entry.billable),
    nonBillable: hours(entry.nonBillable),
    total: hours([...entry.billable, ...entry.nonBillable]),
  });
  const personRows = [...people.values()].map(shape).sort((a, b) => b.total.value - a.total.value);
  const pairRows = [...pairs.values()].map(shape).sort((a, b) => a.person.localeCompare(b.person) || b.total.value - a.total.value);
  const all = personRows.flatMap((entry) => [...entry.billable.records, ...entry.nonBillable.records]);
  const columns = (first) => [
    ...first,
    { key: "billable", label: "Billable hours", type: "hours" },
    { key: "nonBillable", label: "Non-billable hours", type: "hours" },
    { key: "total", label: "Total hours", type: "hours" },
  ];
  return {
    id: "time",
    title: "Staff time",
    summary: { billable: add(all.filter((row) => row.kind === "Billable time").map((row) => row.hours)), nonBillable: add(all.filter((row) => row.kind !== "Billable time").map((row) => row.hours)) },
    sections: [
      {
        title: "By person",
        columns: columns([{ key: "person", label: "Person" }]),
        rows: personRows,
        total: { person: "Total", billable: hours(all.filter((row) => row.kind === "Billable time")), nonBillable: hours(all.filter((row) => row.kind !== "Billable time")), total: hours(all) },
        note: "Running timers are not counted until they stop. A time entry's client is its task's client, or the task's project's client.",
        empty: "No time logged in this period.",
      },
      {
        title: "By person and client",
        columns: columns([{ key: "person", label: "Person" }, { key: "client", label: "Client" }]),
        rows: pairRows,
        empty: "No time logged in this period.",
      },
    ],
  };
}

// --- 6. Tax and TDS --------------------------------------------------------------------

export function taxAndTds(inputs, range) {
  const groups = new Map();
  const missing = [];
  let taxableTotal = 0;
  const issuedRows = [];
  for (const invoice of inputs.invoices.filter((item) => isIssued(item) && within(invoiceDay(item), range))) {
    const totals = storedTotals(invoice);
    const baseTotal = baseAmountOf(invoice, "total_amount");
    if (baseTotal == null) { missing.push(invoiceRow(invoice, inputs.clientMap, totals.total, null)); continue; }
    const ratio = totals.total > 0 ? baseTotal / totals.total : 1;
    const row = invoiceRow(invoice, inputs.clientMap, totals.total, baseTotal);
    taxableTotal += totals.taxable * ratio;
    issuedRows.push(row);
    const parts = totals.taxes.length ? totals.taxes : [{ label: "No tax", rate: 0, amount: 0 }];
    parts.forEach((part) => {
      const key = `${part.label}|${Number(part.rate) || 0}`;
      if (!groups.has(key)) groups.set(key, { tax: part.label, rate: Number(part.rate) || 0, taxable: 0, amount: 0, records: [] });
      const group = groups.get(key);
      // Each line shows the taxable value it applies to; the total counts each invoice once.
      group.taxable += totals.taxable * ratio;
      group.amount += (Number(part.amount) || 0) * ratio;
      group.records.push(row);
    });
  }
  const taxRows = [...groups.values()]
    .sort((a, b) => (a.tax === "No tax") - (b.tax === "No tax") || a.tax.localeCompare(b.tax) || a.rate - b.rate)
    .map((group) => ({ tax: group.tax, rate: group.tax === "No tax" ? "" : group.rate, taxable: cell(group.taxable, group.records), amount: cell(group.amount, group.records) }));
  const received = periodTotals(inputs, range);
  const tdsRows = [];
  const tdsMissing = [];
  for (const entry of inputs.incomeEntries.filter((item) => Number(item.tds_amount) > 0 && within(item.date_received, range))) {
    const invoice = entry.invoice_id ? inputs.invoicesById.get(entry.invoice_id) : null;
    const base = tdsBaseOf(entry);
    const row = { ...incomeRow({ kind: "income", record: entry, base }, inputs.clientMap, inputs.invoicesById), kind: "TDS", amount: round2(Number(entry.tds_amount)) };
    if (base == null) { tdsMissing.push(row); continue; }
    tdsRows.push({
      date: dayOf(entry.date_received),
      client: clientName(inputs.clientMap, entry.client_id || invoice?.client_id),
      invoice: invoice ? displayNumber(invoice) : "—",
      receipt: entry.receipt_number || "—",
      amountOwn: recordCurrency(entry) === currencyCode() ? "" : formatCurrency(entry.tds_amount, recordCurrency(entry)),
      amount: cell(base, [row]),
    });
  }
  tdsRows.sort((a, b) => a.date.localeCompare(b.date));
  const tdsTotal = cell(add(tdsRows.map((row) => row.amount.value)), tdsRows.flatMap((row) => row.amount.records));
  return {
    id: "tax",
    title: "Tax and TDS",
    summary: { issuedTax: add(taxRows.map((row) => row.amount.value)), receivedTax: received.tax.value, tds: tdsTotal.value },
    sections: [
      {
        title: "Tax on invoices issued in the period",
        columns: [
          { key: "tax", label: "Tax" },
          { key: "rate", label: "Rate %", type: "number" },
          { key: "taxable", label: "Taxable value", type: MONEY },
          { key: "amount", label: "Tax", type: MONEY },
        ],
        rows: taxRows,
        total: { tax: "Total", rate: "", taxable: cell(taxableTotal, issuedRows), amount: cell(add(taxRows.map((row) => row.amount.value)), taxRows.flatMap((row) => row.amount.records)) },
        note: "By invoice date, for GST or VAT returns. Drafts, proformas and cancelled invoices are left out.",
        empty: "No invoices issued in this period.",
      },
      {
        title: "Tax inside money received",
        columns: [{ key: "line", label: "" }, { key: "amount", label: "Amount", type: MONEY }],
        rows: [{ line: "Tax collected (the same as Financials)", amount: received.tax }],
      },
      {
        title: "Deducted from salaries, still to be paid to the government",
        columns: [
          { key: "tax", label: "Deduction" },
          { key: "deducted", label: "Deducted", type: MONEY },
          { key: "paid", label: "Paid to the government", type: MONEY },
          { key: "left", label: "Still to pay", type: MONEY },
        ],
        rows: received.owed.rows.map((row) => ({
          tax: row.label,
          deducted: cell(row.deducted, row.records.filter((record) => record.base > 0)),
          paid: cell(row.paid, row.records.filter((record) => record.base < 0)),
          left: cell(row.left, row.records),
        })),
        total: { tax: "Total", deducted: cell(add(received.owed.rows.map((row) => row.deducted)), []), paid: cell(add(received.owed.rows.map((row) => row.paid)), []), left: cell(received.owed.left, received.owed.records) },
        note: "PF, ESI, professional tax and TDS on approved payslips for payroll months in this period. Record payments on Payroll > Government.",
        empty: "Nothing deducted from salaries in this period.",
      },
      {
        title: "TDS deducted by clients",
        columns: [
          { key: "date", label: "Date", type: "date" },
          { key: "client", label: "Client" },
          { key: "invoice", label: "Invoice" },
          { key: "receipt", label: "Receipt" },
          { key: "amountOwn", label: "In its currency" },
          { key: "amount", label: "Amount", type: MONEY },
        ],
        rows: tdsRows,
        total: { date: "", client: "Total", invoice: "", receipt: "", amountOwn: "", amount: tdsTotal },
        empty: "No TDS deducted in this period.",
      },
      missingSection([...missing, ...tdsMissing, ...received.missing.filter((row) => row.kind !== "Expense")]),
    ].filter(Boolean),
  };
}

/** All six reports for a period. */
// --- Leads --------------------------------------------------------------------------

/** Leads by source: added, won and lost in the period, win rate, and value won. */
export function leadsReport({ leads = [], leadValues = [] }, range) {
  const workspace = currencyCode();
  const { rows, total, valueOf } = leadsBySource(leads, leadValues, range, { currency: workspace });
  const record = (lead, kind) => {
    const value = valueOf.get(lead.id);
    const amount = round2(Number(value?.amount) || 0);
    const currency = value?.currency || workspace;
    return {
      kind,
      id: lead.id,
      date: kind === "Added" ? dayOf(lead.created_date) : closedOn(lead),
      label: `${leadName(lead)} · ${stageLabel(leadStage(lead))}`,
      amount,
      currency,
      base: currency === workspace ? amount : null,
      to: `/leads?lead=${lead.id}`,
    };
  };
  const count = (list, kind) => ({ value: list.length, records: list.map((lead) => record(lead, kind)) });
  const rate = (value) => (value == null ? "" : `${value}%`);
  const columns = [
    { key: "source", label: "Source" },
    { key: "added", label: "Added", type: "number" },
    { key: "won", label: "Won", type: "number" },
    { key: "lost", label: "Lost", type: "number" },
    { key: "winRate", label: "Win rate" },
    { key: "valueWon", label: `Value won (${workspace})`, type: MONEY },
  ];
  const line = (name, row) => ({
    source: name,
    added: count(row.added, "Added"),
    won: count(row.won, "Won"),
    lost: count(row.lost, "Lost"),
    winRate: rate(row.winRate),
    valueWon: cell(row.valueWon, row.won.filter((lead) => (valueOf.get(lead.id)?.currency || workspace) === workspace).map((lead) => record(lead, "Won"))),
  });
  const other = total.other;
  return {
    id: "leads",
    title: "Leads",
    summary: { added: total.added.length, won: total.won.length, lost: total.lost.length, winRate: total.winRate, valueWon: total.valueWon },
    sections: [
      {
        title: "By source",
        columns,
        rows: rows.map((row) => line(row.label, row)),
        total: line("Total", total),
        note: "Win rate is won ÷ (won + lost), for leads closed in this period. Value won counts the expected value of leads won in this period.",
        empty: "No leads were added, won or lost in this period.",
      },
      ...(other.length ? [{
        title: "Won in another currency (not in Value won)",
        columns: [{ key: "lead", label: "Lead" }, { key: "value", label: "Expected value" }],
        rows: other.map((lead) => ({ lead: leadName(lead), value: `${valueOf.get(lead.id).currency} ${round2(valueOf.get(lead.id).amount).toFixed(2)}` })),
        note: "Leads have no exchange rate, so these are listed apart.",
      }] : []),
    ],
  };
}

export function buildReports(data, range, { today = todayISO(), previous = previousRange(range) } = {}) {
  const inputs = reportInputs(data);
  return [
    profitAndLoss(inputs, range, previous),
    incomeByClient(inputs, range, today),
    unpaidByAge(inputs, range, today),
    clientProfit(inputs, range),
    staffTime(inputs, range),
    taxAndTds(inputs, range),
    leadsReport({ leads: data.leads, leadValues: data.leadValues }, range),
  ];
}

// --- CSV --------------------------------------------------------------------------

const csvValue = (value) => {
  let text = String(value ?? "");
  // Text that a spreadsheet would run as a formula is kept as text.
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
export const cellValue = (value) => (value && typeof value === "object" && "value" in value ? value.value : value);

/** Plain figures: no currency symbols, dates as yyyy-mm-dd, so it opens cleanly in Excel or Sheets. */
export function reportCsv(report, range, workspace = currencyCode()) {
  // Time reports have no money, so no currency line.
  const money = report.sections.some((section) => section.columns.some((column) => column.type === MONEY));
  const lines = [[report.title], [`Period`, range.from, range.to], ...(money ? [[`Currency`, workspace]] : []), []];
  for (const section of report.sections) {
    lines.push([section.title]);
    lines.push(section.columns.map((column) => (column.type === "duration" ? `${column.label} (hours)` : column.label || "")));
    const rows = [...section.rows, ...(section.total ? [section.total] : [])];
    for (const row of rows) {
      lines.push(section.columns.map((column) => {
        const value = cellValue(row[column.key]);
        if (typeof value === "number" && column.type === "duration") return (value / 60).toFixed(2);
        if (typeof value === "number") return column.type === MONEY || column.type === "hours" ? value.toFixed(2) : String(value);
        return value ?? "";
      }));
    }
    lines.push([]);
  }
  return lines.map((line) => line.map(csvValue).join(",")).join("\r\n");
}
