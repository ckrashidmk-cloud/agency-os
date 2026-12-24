// Payroll: who is paid, each month's payslips, payments, advances and expenses.
//
// People are staff with a login (their User record holds monthly_salary,
// currency, joining_date and payment_method) and PayrollPerson records for team
// members without one. Every amount on a payslip is typed in by an admin: PF,
// ESI, professional tax and TDS are never worked out.
//
// Records (admin-only; see 20270110000000_payroll.sql):
//   Payslip        id payslip-<month>-<person>; one per person per month
//   PayrollRun     id payroll-run-<month>; the month was started
//   SalaryAdvance  an advance given to someone
//   Expense        one per salary payment (category "payroll"), linked by payslip_id
import { supabase } from "@/lib/supabaseClient";
import { addMonthsISO, currencyCode, formatCurrency, formatDate, todayISO } from "@/lib/format";
import { round2 } from "@/lib/invoices";
import { profileOf, getStaffStatus } from "@/lib/staffStatus";

export const PAYROLL_MIGRATION = "20270110000000_payroll.sql";
export const DEFAULT_PAYSLIP_PREFIX = "PS";
export const PAYMENT_METHODS = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "upi", label: "UPI" },
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
];
export const paymentMethodLabel = (value) => PAYMENT_METHODS.find((item) => item.value === value)?.label || "";

/** Money typed on a payslip line. */
export const EARNINGS = [
  { key: "base_salary", label: "Salary" },
  { key: "extra_pay", label: "Extra pay" },
  { key: "bonus", label: "Bonus" },
];
export const DEDUCTIONS = [
  { key: "leave_deduction", label: "Unpaid leave" },
  { key: "advance_recovered", label: "Salary advance recovered" },
  { key: "pf", label: "PF" },
  { key: "esi", label: "ESI" },
  { key: "professional_tax", label: "Professional tax" },
  { key: "tds", label: "TDS" },
  { key: "other_deductions", label: "Other deductions" },
];
export const STATUS_LABELS = { draft: "Draft", approved: "Approved", part_paid: "Part paid", paid: "Paid" };

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (month) => (/^\d{4}-\d{2}$/.test(month || "") ? `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}` : "");
export const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

// --- People ----------------------------------------------------------------------

export const personKeyForUser = (id) => `user:${id}`;
export const personKeyForPerson = (id) => `person:${id}`;

/**
 * Everyone payroll can pay: active staff with a login (not customers), and
 * PayrollPerson records. Each has the same fields, wherever they are stored.
 */
export function payrollPeople(users = [], people = []) {
  const fromUsers = users
    .filter((user) => ["admin", "user", undefined, null, ""].includes(profileOf(user).role))
    .map((user) => {
      const profile = profileOf(user);
      return {
        key: personKeyForUser(user.id),
        kind: "user",
        id: user.id,
        user_id: user.id,
        name: profile.full_name || profile.email || "Unnamed",
        email: profile.email || "",
        monthly_salary: number(profile.monthly_salary),
        currency: profile.currency || currencyCode(),
        joining_date: profile.joining_date || "",
        payment_method: profile.payment_method || "",
        active: !["inactive"].includes(getStaffStatus(user)),
      };
    });
  const withoutLogin = people.map((person) => ({
    key: personKeyForPerson(person.id),
    kind: "person",
    id: person.id,
    user_id: "",
    name: person.full_name || "Unnamed",
    email: "",
    monthly_salary: number(person.monthly_salary),
    currency: person.currency || currencyCode(),
    joining_date: person.joining_date || "",
    payment_method: person.payment_method || "",
    active: person.active !== false,
    notes: person.notes || "",
  }));
  return [...fromUsers, ...withoutLogin].sort((a, b) => a.name.localeCompare(b.name));
}

/** Who goes on a month's payroll: active, with a salary, and joined by the end of the month. */
export function payableIn(people, month) {
  const end = `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
  return people.filter((person) => person.active && person.monthly_salary > 0 && (!person.joining_date || person.joining_date <= end));
}

// --- Payslips --------------------------------------------------------------------

/** The fixed id: a second payslip for the same person and month is refused. */
export const payslipId = (month, personKey) => `payslip-${month}-${String(personKey).replace(/[^A-Za-z0-9-]+/g, "-")}`;
export const runId = (month) => `payroll-run-${month}`;

export function draftPayslip(person, month) {
  return {
    id: payslipId(month, person.key),
    person_key: person.key,
    user_id: person.user_id || "",
    person_name: person.name,
    month,
    currency: person.currency || currencyCode(),
    status: "draft",
    base_salary: person.monthly_salary,
    extra_pay: 0, bonus: 0,
    unpaid_leave_days: 0,
    ...Object.fromEntries(DEDUCTIONS.map(({ key }) => [key, 0])),
    other_deductions_note: "",
    payment_method: person.payment_method || "",
    joining_date: person.joining_date || "",
    payments: [],
    corrections: [],
  };
}

/** Earnings, deductions, net pay, paid and balance, and the status they give. */
export function payslipFigures(slip = {}) {
  const earnings = round2(EARNINGS.reduce((sum, { key }) => sum + number(slip[key]), 0));
  const deductions = round2(DEDUCTIONS.reduce((sum, { key }) => sum + number(slip[key]), 0));
  const net = round2(Math.max(0, earnings - deductions));
  const paid = round2((slip.payments || []).reduce((sum, payment) => sum + number(payment.amount), 0));
  const balance = round2(Math.max(0, net - paid));
  let status = slip.status || "draft";
  if (status !== "draft") status = paid <= 0 ? "approved" : balance > 0 ? "part_paid" : "paid";
  return { earnings, deductions, net, paid, balance, status };
}

/** The leave deduction the "Work out" button offers: salary ÷ days in the month × days. Never filled in by itself. */
export function leaveSuggestion(slip) {
  const days = number(slip.unpaid_leave_days);
  if (!(days > 0) || !/^\d{4}-\d{2}$/.test(slip.month || "")) return 0;
  return round2((number(slip.base_salary) / daysInMonth(slip.month)) * days);
}

/** A message for the first problem with a payslip's figures, or "". */
export function payslipProblem(slip, { advanceLeft = Infinity } = {}) {
  for (const { key, label } of [...EARNINGS, ...DEDUCTIONS, { key: "unpaid_leave_days", label: "Unpaid leave days" }]) {
    if (number(slip[key]) < 0) return `${label} cannot be below 0.`;
  }
  if (number(slip.unpaid_leave_days) > daysInMonth(slip.month)) return `Unpaid leave days cannot be more than the ${daysInMonth(slip.month)} days in ${monthLabel(slip.month)}.`;
  const { earnings, deductions } = payslipFigures(slip);
  if (deductions > earnings) return `Deductions (${formatCurrency(deductions, slip.currency)}) are more than the pay (${formatCurrency(earnings, slip.currency)}).`;
  if (number(slip.advance_recovered) > round2(advanceLeft) + 0.004) return `Only ${formatCurrency(Math.max(0, advanceLeft), slip.currency)} of salary advances is left to recover.`;
  if (number(slip.other_deductions) > 0 && !String(slip.other_deductions_note || "").trim()) return "Say what the other deductions are for.";
  return "";
}

/** A message if this payment cannot be recorded, or "". */
export function paymentProblem({ amount, date }, slip, { existingId = null } = {}) {
  const value = number(amount);
  if (!(value > 0)) return "Enter an amount greater than 0.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "Choose the date it was paid.";
  const others = (slip.payments || []).filter((payment) => payment.id !== existingId);
  const left = round2(payslipFigures(slip).net - others.reduce((sum, payment) => sum + number(payment.amount), 0));
  if (value > left + 0.004) return `Only ${formatCurrency(left, slip.currency)} is left to pay on this payslip.`;
  return "";
}

export const isLockedPayslip = (slip) => payslipFigures(slip).status === "paid";

/** Next payslip number, from the locked counter (20270110000000_payroll.sql). */
export class PayslipNumberingNotReadyError extends Error {
  constructor() {
    super("Payslip numbering needs a database update. Ask an administrator to run 20270110000000_payroll.sql.");
    this.name = "PayslipNumberingNotReadyError";
  }
}
export async function nextPayslipNumber({ prefix = DEFAULT_PAYSLIP_PREFIX, month }, client = supabase) {
  const { data, error } = await client.rpc("next_payslip_number", { prefix: prefix || DEFAULT_PAYSLIP_PREFIX, pay_month: `${month}-01` });
  if (error) {
    if (error.code === "PGRST202" || /next_payslip_number/.test(error.message || "")) throw new PayslipNumberingNotReadyError();
    throw error;
  }
  return data;
}

// --- Advances --------------------------------------------------------------------

/**
 * Per person: given, recovered on payslips (not drafts) and the balance left.
 * `excludeId` leaves one payslip out, so a payslip being edited can check what it may recover.
 */
export function advanceBalance(personKey, advances = [], payslips = [], { excludeId = null, includeDrafts = false } = {}) {
  const given = round2(advances.filter((advance) => advance.person_key === personKey).reduce((sum, advance) => sum + number(advance.amount), 0));
  const recovered = round2(payslips
    .filter((slip) => slip.person_key === personKey && slip.id !== excludeId && (includeDrafts || slip.status !== "draft"))
    .reduce((sum, slip) => sum + number(slip.advance_recovered), 0));
  return { given, recovered, left: round2(given - recovered) };
}

// --- Expenses ----------------------------------------------------------------------

export const PAYROLL_CATEGORY = "payroll";
export const expenseIdFor = (slip, payment) => `payroll-${slip.id}-${payment.id}`;

/** The expense a salary payment makes: dated when paid, in the payslip's currency. */
export function expenseForPayment(slip, payment) {
  return {
    id: expenseIdFor(slip, payment),
    category: PAYROLL_CATEGORY,
    amount: round2(number(payment.amount)),
    currency: slip.currency || currencyCode(),
    date_incurred: payment.date,
    description: `Salary ${monthLabel(slip.month)}: ${slip.person_name}`,
    vendor: slip.person_name,
    payslip_id: slip.id,
    payment_id: payment.id,
    status: "paid",
  };
}

/** Payroll expenses logged in a month that are not linked to a payslip, advance or government payment yet. */
export function unlinkedPayrollExpenses(expenses = [], month) {
  return expenses.filter((expense) => expense.category === PAYROLL_CATEGORY
    && !expense.payslip_id && !expense.advance_id && !expense.statutory_type
    && String(expense.date_incurred || "").slice(0, 7) === month);
}

// Advances are paid out when given, so each makes one Payroll expense then.
// Recovering it later on a payslip lowers the net pay, and the salary payment
// expense is that net amount: advance + net paid = the salary cost, counted once.
export const advanceExpenseId = (advance) => `payroll-advance-${advance.id}`;

export function expenseForAdvance(advance) {
  return {
    id: advanceExpenseId(advance),
    category: PAYROLL_CATEGORY,
    amount: round2(number(advance.amount)),
    currency: advance.currency || currencyCode(),
    date_incurred: advance.date,
    description: `Salary advance: ${advance.person_name}`,
    vendor: advance.person_name,
    advance_id: advance.id,
    status: "paid",
  };
}

// --- Deducted from salaries, still to be paid to the government -----------------

/** Deductions withheld from pay that belong to the government until they are paid over. */
export const STATUTORY = [
  { key: "pf", label: "PF" },
  { key: "esi", label: "ESI" },
  { key: "professional_tax", label: "Professional tax" },
  { key: "tds", label: "TDS" },
];
export const statutoryLabel = (key) => STATUTORY.find((item) => item.key === key)?.label || key;

/**
 * Per type: deducted on approved and paid payslips, paid to the government
 * (expenses with statutory_type), and still to pay. `months` limits both to
 * payslips and payments for those payroll months.
 * @returns {{ rows: {key, label, currency, deducted, paid, left, payslips, payments}[], left: number }}
 */
export function statutoryOwed({ payslips = [], expenses = [], inMonth = () => true, currency = currencyCode() }) {
  const issued = payslips.filter((slip) => slip.status && slip.status !== "draft" && inMonth(slip.month) && (slip.currency || currencyCode()) === currency);
  const payments = expenses.filter((expense) => expense.statutory_type && inMonth(expense.statutory_month) && (expense.currency || currencyCode()) === currency);
  const rows = STATUTORY.map(({ key, label }) => {
    const slips = issued.filter((slip) => number(slip[key]) > 0);
    const paidTo = payments.filter((expense) => expense.statutory_type === key);
    const deducted = round2(slips.reduce((sum, slip) => sum + number(slip[key]), 0));
    const paid = round2(paidTo.reduce((sum, expense) => sum + number(expense.amount), 0));
    return { key, label, currency, deducted, paid, left: round2(deducted - paid), payslips: slips, payments: paidTo };
  }).filter((row) => row.deducted > 0 || row.paid > 0);
  return { rows, left: round2(rows.reduce((sum, row) => sum + row.left, 0)) };
}

/** A payment to the government of what was deducted from salaries: a Payroll expense. */
export function expenseForStatutory({ type, month, amount, date, reference = "", currency = currencyCode() }) {
  return {
    category: PAYROLL_CATEGORY,
    amount: round2(number(amount)),
    currency,
    date_incurred: date,
    description: `${statutoryLabel(type)} for ${monthLabel(month)} paid to the government`,
    vendor: "Government",
    reference: String(reference || "").trim(),
    statutory_type: type,
    statutory_month: month,
    status: "paid",
  };
}

// --- Needs attention -------------------------------------------------------------

/**
 * "Salaries due": approved or part-paid payslips with something left to pay,
 * plus last month when active salaried people have no payslip yet.
 * @returns {{ count, unpaid: object[], missingMonth: string, missingPeople: object[] }}
 */
export function salariesDue({ payslips = [], people = [], today = todayISO() }) {
  const unpaid = payslips.filter((slip) => ["approved", "part_paid"].includes(payslipFigures(slip).status) && payslipFigures(slip).balance > 0);
  const lastMonth = addMonthsISO(today.slice(0, 7), -1);
  const have = new Set(payslips.filter((slip) => slip.month === lastMonth).map((slip) => slip.person_key));
  const missingPeople = payableIn(people, lastMonth).filter((person) => !have.has(person.key));
  return { count: unpaid.length + missingPeople.length, unpaid, missingMonth: missingPeople.length ? lastMonth : "", missingPeople };
}

/** Text for a correction kept in the payslip's history. */
export function correctionEntry(reason, by = "") {
  return { at: new Date().toISOString(), reason: String(reason || "").trim(), by };
}

export const payslipTitle = (slip) => `${slip.payslip_number || "Payslip"} · ${slip.person_name} · ${monthLabel(slip.month)}`;
export const paymentLine = (payment, currency) => `${formatDate(payment.date)} · ${formatCurrency(payment.amount, currency)}${payment.method ? ` · ${paymentMethodLabel(payment.method)}` : ""}${payment.reference ? ` · ${payment.reference}` : ""}`;
