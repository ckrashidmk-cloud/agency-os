// Recurring expenses: bills paid again and again (rent, software, internet).
//
// A RecurringExpense record (admins only; 20270114000000_recurring_expenses.sql):
//   name, paid_to, category (never "payroll"), amount, currency, exchange_rate,
//   base_currency, amount_type "fixed" | "estimate", repeat (see EXPENSE_REPEATS),
//   first_due_date, end_date "" or "yyyy-MM-dd", payment_method, auto_paid,
//   notes, status "active" | "paused" | "stopped",
//   tracking_from   the day it was added: earlier due dates are never "overdue"
//   pauses          [{ from, to }]: due dates inside a pause are left out
//   stopped_on      due dates after it are left out
//   skipped_periods due dates skipped this time (Undo takes one back out)
//   skipped_on      { due date: the day it was skipped }, so a bill from an earlier month
//                   skipped this month still shows this month (skips made before this
//                   field existed have no date and show only in their own month)
//
// It is a plan, never money spent. Financials, Reports and Net Profit count only
// Expense records. Marking a due date paid makes ONE normal Expense (id fixed as
// recurring-<item>-<date>, linked by recurring_expense_id and recurring_period),
// or links one that was already logged. The database refuses a second one.
//
// Salaries come only from Payroll, read-only here: real payslips for a month
// that has them, else each active person's monthly salary. Payroll expenses are
// never added on top, so a salary is never counted twice.
import { db } from "@/lib/dataClient";
import { addDaysISO, addMonthsISO, currencyCode, nowISO, todayISO } from "@/lib/format";
import { baseAmountOf, exchangeFields } from "@/lib/money";
import { periodsBetween, EXPENSE_REPEATS } from "@/lib/recurring";
import { PAYMENT_METHODS, payableIn, payslipFigures } from "@/lib/payroll";
import { round2 } from "@/lib/invoices";

export { EXPENSE_REPEATS };
export const RECURRING_EXPENSE_MIGRATION = "20270114000000_recurring_expenses.sql";
export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "CAD", "AUD", "AED", "SGD"];
export const AMOUNT_TYPES = [
  { value: "fixed", label: "Fixed amount" },
  { value: "estimate", label: "Amount changes (estimate)" },
];
export const STATUS_LABELS = { active: "Active", paused: "Paused", stopped: "Stopped" };
export const PAYROLL = "payroll";
export const METHODS = [...PAYMENT_METHODS, { value: "card", label: "Card" }, { value: "auto_debit", label: "Auto debit" }];
export const methodLabel = (value) => METHODS.find((method) => method.value === value)?.label || "";
export const DUE_SOON_DAYS = 7;

export const GROUPS = [
  { key: "salaries", label: "Salaries" },
  { key: "subscriptions", label: "Subscriptions" },
  { key: "bills", label: "Bills and rent" },
  { key: "other", label: "Other" },
];
const GROUP_OF = { payroll: "salaries", software: "subscriptions", utilities: "bills", rent: "bills", insurance: "bills" };
export const groupOf = (category) => GROUP_OF[category] || "other";

export const repeatLabel = (repeat) => EXPENSE_REPEATS.find((item) => item.value === repeat)?.label || "Monthly";

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const monthEnd = (month) => addDaysISO(`${addMonthsISO(month, 1)}-01`, -1);
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** The shared schedule shape (recurring.js) for an item. */
function scheduleOf(item) {
  return {
    start_date: item.first_due_date,
    end_date: isDate(item.end_date) ? item.end_date : "",
    repeat: item.repeat,
    day_of_month: Number(String(item.first_due_date || "").slice(8, 10)) || 1,
  };
}

const inPause = (item, date) => (item.pauses || []).some((pause) => date >= pause.from && (!pause.to || date < pause.to));

/**
 * The item's due dates from `from` to `to`: never before it was added, never in a
 * pause, never after it was stopped. Skipped and paid dates are still listed.
 */
export function dueDates(item, from, to) {
  if (!item || !isDate(item.first_due_date)) return [];
  const start = isDate(item.tracking_from) && item.tracking_from > from ? item.tracking_from : from;
  const end = item.status === "stopped" && isDate(item.stopped_on) && item.stopped_on < to ? item.stopped_on : to;
  return periodsBetween(scheduleOf(item), start, end).filter((date) => !inPause(item, date));
}

/** What an item is expected to cost, in the workspace currency, or null without a rate. */
export function expectedBase(item, workspace = currencyCode()) {
  return baseAmountOf({ currency: item.currency || workspace, amount: item.amount, exchange_rate: item.exchange_rate, base_currency: item.base_currency }, "amount", workspace);
}

export const paidKey = (itemId, period) => `${itemId}|${period}`;

/** Expenses that pay a recurring item, by item and due date. */
export function paidMap(expenses = []) {
  const map = new Map();
  for (const expense of expenses) {
    if (expense?.recurring_expense_id && isDate(expense.recurring_period)) map.set(paidKey(expense.recurring_expense_id, expense.recurring_period), expense);
  }
  return map;
}

/**
 * One due date of one item.
 * state: "paid" | "skipped" | "overdue" | "due_soon" | "upcoming"
 * amount/currency are the real expense's once paid, else the item's (an estimate when it changes).
 * base is in the workspace currency, or null when a rate is missing.
 */
export function entryFor(item, period, paid, today = todayISO(), workspace = currencyCode()) {
  const expense = paid.get(paidKey(item.id, period)) || null;
  const skipped = (item.skipped_periods || []).includes(period);
  const state = expense ? "paid" : skipped ? "skipped" : period < today ? "overdue" : period <= addDaysISO(today, DUE_SOON_DAYS) ? "due_soon" : "upcoming";
  const source = expense || item;
  return {
    key: paidKey(item.id, period),
    kind: "bill",
    item,
    period,
    state,
    expense,
    group: groupOf(item.category),
    amount: round2(number(source.amount)),
    currency: source.currency || workspace,
    estimate: !expense && item.amount_type === "estimate",
    base: expense ? baseAmountOf(expense, "amount", workspace) : expectedBase(item, workspace),
  };
}

/** Bills in a date range, every state. */
export function billEntries(items = [], expenses = [], from, to, today = todayISO()) {
  const paid = paidMap(expenses);
  return items.flatMap((item) => dueDates(item, from, to).map((period) => entryFor(item, period, paid, today)))
    .sort((a, b) => a.period.localeCompare(b.period) || String(a.item.name).localeCompare(String(b.item.name)));
}

/** Unpaid, not skipped bills due before today, from the day each item was added. */
const earliestDue = (items, today) => items.reduce((min, item) => (isDate(item.first_due_date) && item.first_due_date < min ? item.first_due_date : min), today);

export function overdueBills(items = [], expenses = [], today = todayISO()) {
  return billEntries(items, expenses, earliestDue(items, today), addDaysISO(today, -1), today).filter((entry) => entry.state === "overdue");
}

/** Unpaid, not skipped bills due from today to 7 days ahead. */
export function billsDueSoon(items = [], expenses = [], today = todayISO()) {
  return billEntries(items, expenses, today, addDaysISO(today, DUE_SOON_DAYS), today).filter((entry) => entry.state === "due_soon");
}

// --- Salaries (read-only, from Payroll) --------------------------------------------

/**
 * Salaries for a month. A person with a payslip that month: its real net pay,
 * paid and still to pay. Anyone else on that month's payroll: their monthly salary.
 * Each person is counted once.
 */
export function salaryEntries({ people = [], payslips = [], month, workspace = currencyCode() }) {
  const slips = payslips.filter((slip) => slip.month === month);
  const covered = new Set(slips.map((slip) => slip.person_key));
  const base = (amount, currency) => baseAmountOf({ currency, amount }, "amount", workspace);
  const fromSlips = slips.map((slip) => {
    const figures = payslipFigures(slip);
    const currency = slip.currency || workspace;
    return {
      key: `salary|${slip.id}`, kind: "salary", group: "salaries", name: slip.person_name, month,
      source: "payslip", amount: figures.net, paid: figures.paid, toPay: figures.balance, currency,
      base: base(figures.net, currency), paidBase: base(figures.paid, currency), toPayBase: base(figures.balance, currency),
      state: figures.balance > 0 ? "to_pay" : "paid",
    };
  });
  const estimated = payableIn(people, month).filter((person) => !covered.has(person.key)).map((person) => {
    const currency = person.currency || workspace;
    return {
      key: `salary|${month}|${person.key}`, kind: "salary", group: "salaries", name: person.name, month,
      source: "salary", amount: round2(person.monthly_salary), paid: 0, toPay: round2(person.monthly_salary), currency,
      base: base(person.monthly_salary, currency), paidBase: 0, toPayBase: base(person.monthly_salary, currency),
      state: "to_pay",
    };
  });
  return [...fromSlips, ...estimated].sort((a, b) => a.name.localeCompare(b.name));
}

/** True when nobody on Payroll has a monthly salary set. */
export const salariesNotSetUp = (people = []) => !people.some((person) => person.active && person.monthly_salary > 0);

// --- Totals -------------------------------------------------------------------------

const add = (total, value) => round2(total + value);

/**
 * This month: overdue bills (any earlier month), bills due this month, and
 * salaries. Totals are in the workspace currency; entries without a rate are in
 * `missing` and left out.
 * @returns {{ month, bills: object[], salaries: object[], toPay, paid, total, missing: object[] }}
 */
export function thisMonth({ items = [], expenses = [], people = [], payslips = [], today = todayISO(), workspace = currencyCode() }) {
  const month = today.slice(0, 7);
  const start = `${month}-01`;
  const end = monthEnd(month);
  // Due before this month: still unpaid (overdue), paid this month (shown as paid in the
  // month it was paid), or skipped this month (shown as skipped, counted in no total).
  // A bill is in one of these lists only, so no total counts it twice.
  const earlier = billEntries(items, expenses, earliestDue(items, today), addDaysISO(start, -1), today);
  const overdue = earlier.filter((entry) => entry.state === "overdue");
  const paidLate = earlier.filter((entry) => entry.state === "paid" && entry.expense.date_incurred >= start && entry.expense.date_incurred <= end);
  const inMonth = (date) => Boolean(date) && date >= start && date <= end;
  const skippedLate = earlier.filter((entry) => entry.state === "skipped" && inMonth((entry.item.skipped_on || {})[entry.period]));
  const current = billEntries(items, expenses, start, end, today);
  const bills = [...overdue, ...paidLate, ...skippedLate].sort((a, b) => a.period.localeCompare(b.period) || String(a.item.name).localeCompare(String(b.item.name))).concat(current);
  const salaries = salaryEntries({ people, payslips, month, workspace });
  let toPay = 0;
  let paid = 0;
  const missing = [];
  for (const entry of bills) {
    if (entry.state === "skipped") continue;
    if (entry.base == null) { missing.push(entry); continue; }
    if (entry.state === "paid") paid = add(paid, entry.base);
    else toPay = add(toPay, entry.base);
  }
  for (const entry of salaries) {
    if (entry.base == null) { missing.push(entry); continue; }
    paid = add(paid, entry.paidBase);
    toPay = add(toPay, entry.toPayBase);
  }
  return { month, bills, salaries, toPay, paid, total: add(toPay, paid), missing };
}

/**
 * The coming months, starting with this one. Each month's bills (skipped ones
 * left out) and salaries, its total and its total per group.
 * @returns {{ months: { month, entries, total, groups, missing }[], average, missing: object[] }}
 */
export function comingMonths({ items = [], expenses = [], people = [], payslips = [], count = 3, today = todayISO(), workspace = currencyCode() }) {
  const first = today.slice(0, 7);
  const months = [];
  for (let i = 0; i < count; i += 1) {
    const month = addMonthsISO(first, i);
    const bills = billEntries(items, expenses, `${month}-01`, monthEnd(month), today).filter((entry) => entry.state !== "skipped");
    const salaries = salaryEntries({ people, payslips, month, workspace });
    const entries = [...salaries, ...bills];
    const groups = Object.fromEntries(GROUPS.map(({ key }) => [key, 0]));
    const missing = [];
    let total = 0;
    for (const entry of entries) {
      if (entry.base == null) { missing.push(entry); continue; }
      groups[entry.group] = add(groups[entry.group], entry.base);
      total = add(total, entry.base);
    }
    months.push({ month, entries, total, groups, missing });
  }
  const sum = months.reduce((total, month) => total + month.total, 0);
  return { months, average: months.length ? round2(sum / months.length) : 0, missing: months.flatMap((month) => month.missing) };
}

// --- Changes ------------------------------------------------------------------------

/** A new item's fields from a logged expense: never its date, amount paid history or links. */
export function itemFromExpense(expense = {}, today = todayISO()) {
  return {
    name: expense.description || "",
    paid_to: expense.vendor || "",
    category: expense.category && expense.category !== PAYROLL ? expense.category : "other",
    amount: expense.amount ?? "",
    currency: expense.currency || currencyCode(),
    exchange_rate: expense.exchange_rate ?? null,
    amount_type: "fixed",
    repeat: "monthly",
    first_due_date: isDate(expense.date_incurred) && expense.date_incurred >= today ? expense.date_incurred : sameDayNextMonth(expense.date_incurred, today),
    end_date: "",
    payment_method: expense.payment_method || "",
    auto_paid: false,
    notes: expense.notes || "",
    status: "active",
  };
}

/** The next date on or after today with the same day of month as `date` (or the month's last day). */
function sameDayNextMonth(date, today) {
  if (!isDate(date)) return today;
  const schedule = { start_date: date, repeat: "monthly", day_of_month: Number(date.slice(8, 10)) };
  return periodsBetween(schedule, today, addDaysISO(today, 62))[0] || today;
}

/** Problems with an item before it is saved, in plain words, or "" when it is fine. */
export function itemProblem(form = {}) {
  if (!String(form.name || "").trim()) return "Give it a name.";
  if (form.category === PAYROLL) return "Salaries come from Payroll. Choose another category.";
  if (form.amount === "" || form.amount == null || !(Number(form.amount) >= 0)) return "Enter an amount of 0 or more.";
  if (!isDate(form.first_due_date)) return "Enter the first due date.";
  if (isDate(form.end_date) && form.end_date < form.first_due_date) return "The end date is before the first due date.";
  return "";
}

/** The record to save from the form. Changing the amount affects only unpaid and future dates: expenses already made are never touched. */
export function itemRecord(form, existing = null, today = todayISO(), workspace = currencyCode()) {
  const currency = form.currency || workspace;
  return {
    name: String(form.name).trim(),
    paid_to: String(form.paid_to || "").trim(),
    category: form.category || "other",
    amount: round2(Number(form.amount)),
    currency,
    ...exchangeFields({ currency, amount: Number(form.amount), rate: form.exchange_rate }, workspace),
    amount_type: form.amount_type === "estimate" ? "estimate" : "fixed",
    repeat: EXPENSE_REPEATS.some((item) => item.value === form.repeat) ? form.repeat : "monthly",
    first_due_date: form.first_due_date,
    end_date: isDate(form.end_date) ? form.end_date : "",
    payment_method: form.payment_method || "",
    auto_paid: Boolean(form.auto_paid),
    notes: form.notes || "",
    status: existing?.status || "active",
    tracking_from: existing?.tracking_from || today,
    pauses: existing?.pauses || [],
    skipped_periods: existing?.skipped_periods || [],
    skipped_on: existing?.skipped_on || {},
    ...(existing?.stopped_on ? { stopped_on: existing.stopped_on } : {}),
  };
}

export const pausePatch = (item, today = todayISO()) => ({ status: "paused", pauses: [...(item.pauses || []), { from: today, to: "" }] });
/** Resume: due dates that fell during the pause stay left out. */
export const resumePatch = (item, today = todayISO()) => ({
  status: "active",
  pauses: (item.pauses || []).map((pause) => (pause.to ? pause : { ...pause, to: today })),
});
/** Stop: no due dates after today. Earlier unpaid ones can still be paid. */
export const stopPatch = (item, today = todayISO()) => ({ ...(item.status === "paused" ? resumePatch(item, today) : {}), status: "stopped", stopped_on: today });
export const skipPatch = (item, period, today = todayISO()) => ({
  skipped_periods: [...new Set([...(item.skipped_periods || []), period])].sort(),
  skipped_on: { ...(item.skipped_on || {}), [period]: (item.skipped_on || {})[period] || today },
});
export const unskipPatch = (item, period) => {
  const { [period]: _undone, ...skippedOn } = item.skipped_on || {};
  return { skipped_periods: (item.skipped_periods || []).filter((date) => date !== period), skipped_on: skippedOn };
};

export const expenseIdFor = (item, period) => `recurring-${item.id}-${period}`;

/** The one normal Expense that pays a due date. */
export function paidExpense(item, period, { date, amount, currency, rate, method, receipt = "", userId = "" }, workspace = currencyCode()) {
  const code = currency || item.currency || workspace;
  return {
    id: expenseIdFor(item, period),
    description: item.name,
    vendor: item.paid_to || "",
    category: item.category || "other",
    amount: round2(Number(amount)),
    currency: code,
    ...exchangeFields({ currency: code, amount: Number(amount), rate }, workspace),
    date_incurred: date,
    payment_method: method || "",
    notes: item.notes || "",
    status: "paid",
    recurring_expense_id: item.id,
    recurring_period: period,
    ...(receipt ? { receipt_file_uri: receipt } : {}),
    ...(userId ? { logged_by: userId } : {}),
    paid_confirmed_at: nowISO(),
  };
}

export class AlreadyPaidError extends Error {
  constructor(expense) {
    super("This due date is already paid.");
    this.name = "AlreadyPaidError";
    this.expense = expense;
  }
}

const isDuplicate = (error) => error?.code === "23505" || /duplicate key|already exists/i.test(error?.message || "");

async function findPaid(item, period) {
  const byId = await db.entities.Expense.get(expenseIdFor(item, period));
  if (byId) return byId;
  const list = await db.entities.Expense.list("-date_incurred", 2000);
  return (list || []).find((expense) => expense.recurring_expense_id === item.id && expense.recurring_period === period) || null;
}

/**
 * Mark one due date paid: make its Expense. A person always confirms this; it is
 * never called on its own. A second one is refused (here and by the database).
 * @throws {AlreadyPaidError}
 */
export async function markPaid(item, period, details) {
  const existing = await findPaid(item, period);
  if (existing) throw new AlreadyPaidError(existing);
  try {
    return await db.entities.Expense.create(paidExpense(item, period, details));
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    // Another tab paid it at the same moment.
    throw new AlreadyPaidError(await findPaid(item, period));
  }
}

/** Expenses that could pay a due date instead: not linked yet, never Payroll, nearest date first. */
export function linkableExpenses(expenses = [], period) {
  const days = (date) => Math.abs((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${period}T00:00:00Z`)) / 86400000);
  return expenses
    .filter((expense) => !expense.recurring_expense_id && expense.category !== PAYROLL
      && !expense.payslip_id && !expense.advance_id && !expense.statutory_type
      && isDate(expense.date_incurred) && days(expense.date_incurred) <= 45)
    .sort((a, b) => days(a.date_incurred) - days(b.date_incurred));
}

/** Link a logged expense to a due date instead of making a new one. */
export async function linkExpense(item, period, expense) {
  const existing = await findPaid(item, period);
  if (existing) throw new AlreadyPaidError(existing);
  try {
    return await db.entities.Expense.update(expense.id, { recurring_expense_id: item.id, recurring_period: period });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    throw new AlreadyPaidError(await findPaid(item, period));
  }
}

/** Undo a payment made here: a linked expense is unlinked, one made here is deleted. */
export async function undoPaid(item, period, expense) {
  if (expense.id === expenseIdFor(item, period)) return db.entities.Expense.delete(expense.id);
  return db.entities.Expense.update(expense.id, { recurring_expense_id: null, recurring_period: null });
}

