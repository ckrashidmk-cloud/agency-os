// Saving payroll: start a month, approve, pay, correct. Every write goes through
// here, so the rules (one payslip per person and month, one expense per payment,
// locked paid payslips) are kept in one place. The database checks them too.
import { db } from "@/lib/dataClient";
import { isNumberTaken } from "@/lib/invoices";
import {
  DEFAULT_PAYSLIP_PREFIX, advanceBalance, advanceExpenseId, correctionEntry, draftPayslip, expenseForAdvance,
  expenseForPayment, expenseForStatutory, expenseIdFor, nextPayslipNumber, payableIn, payslipFigures, payslipProblem, runId,
} from "@/lib/payroll";

const paymentId = () => `pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * Start a month: a draft payslip for each payable person who has none. Safe to
 * run twice: existing payslips (and ones another tab just made) are skipped.
 * @returns {{ created: object[], skipped: number, failed: {name, message}[] }}
 */
export async function startMonth(month, people, existing = []) {
  await db.entities.PayrollRun.create({ id: runId(month), month, started_at: new Date().toISOString() }).catch((error) => {
    if (!isNumberTaken(error)) throw error;
  });
  const have = new Set(existing.filter((slip) => slip.month === month).map((slip) => slip.person_key));
  const created = [];
  const failed = [];
  let skipped = 0;
  for (const person of payableIn(people, month)) {
    if (have.has(person.key)) { skipped += 1; continue; }
    try {
      created.push(await db.entities.Payslip.create(draftPayslip(person, month)));
    } catch (error) {
      if (isNumberTaken(error)) skipped += 1;
      else failed.push({ name: person.name, message: error?.message || "Could not be saved." });
    }
  }
  return { created, skipped, failed };
}

/** Save changes to a draft or approved payslip. A paid one needs correct() instead. */
export async function savePayslip(slip, changes, { advances = [], payslips = [] } = {}) {
  const next = { ...slip, ...changes };
  const problem = payslipProblem(next, { advanceLeft: advanceBalance(slip.person_key, advances, payslips, { excludeId: slip.id, includeDrafts: true }).left });
  if (problem) throw new Error(problem);
  const figures = payslipFigures(next);
  if (figures.paid > figures.net) throw new Error("Net pay would be less than what was already paid. Remove a payment first.");
  if (payslipFigures(slip).status === "paid") throw new Error("This payslip is paid and locked. Use Correct, and give a reason.");
  return db.entities.Payslip.update(slip.id, { ...changes, status: slip.status === "draft" ? "draft" : figures.status }, { base: slip });
}

/** Approve: the payslip gets its number (kept if it already has one). */
export async function approvePayslip(slip, { prefix = DEFAULT_PAYSLIP_PREFIX, advances = [], payslips = [] } = {}) {
  const problem = payslipProblem(slip, { advanceLeft: advanceBalance(slip.person_key, advances, payslips, { excludeId: slip.id, includeDrafts: true }).left });
  if (problem) throw new Error(problem);
  const number = slip.payslip_number || await nextPayslipNumber({ prefix, month: slip.month });
  return db.entities.Payslip.update(slip.id, { status: payslipFigures({ ...slip, status: "approved" }).status, payslip_number: number, approved_at: new Date().toISOString() });
}

/**
 * Record a salary payment, then its expense: a new one with a fixed id (never
 * made twice), or an existing unlinked Payroll expense chosen by the admin.
 * @returns {{ slip, expenseError }} expenseError: the payment is saved, the expense is not (retry with ensureExpense).
 */
export async function recordSalaryPayment(slip, { date, amount, method, reference }, { linkExpenseId = "" } = {}) {
  const payment = { id: paymentId(), date, amount: Number(amount), method: method || "", reference: String(reference || "").trim() };
  payment.expense_id = linkExpenseId || expenseIdFor(slip, payment);
  const payments = [...(slip.payments || []), payment];
  const status = payslipFigures({ ...slip, payments }).status;
  const saved = await db.entities.Payslip.update(slip.id, { payments, status, ...(status === "paid" ? { paid_at: new Date().toISOString() } : {}) });
  try {
    await ensureExpense({ ...slip, ...saved, payments }, payment);
    return { slip: saved, payment, expenseError: null };
  } catch (error) {
    return { slip: saved, payment, expenseError: error };
  }
}

/** Make or link a payment's expense. Safe to repeat. */
export async function ensureExpense(slip, payment) {
  if (payment.expense_id && payment.expense_id !== expenseIdFor(slip, payment)) {
    return db.entities.Expense.update(payment.expense_id, { payslip_id: slip.id, payment_id: payment.id });
  }
  try {
    return await db.entities.Expense.create(expenseForPayment(slip, payment));
  } catch (error) {
    if (isNumberTaken(error)) return null; // Already made.
    throw error;
  }
}

/**
 * Remove a payment, and its expense: deleted if this payment made it, unlinked
 * if it was an existing expense. A paid payslip needs a reason.
 */
export async function removeSalaryPayment(slip, paymentIdToRemove, { reason = "", by = "" } = {}) {
  const payment = (slip.payments || []).find((item) => item.id === paymentIdToRemove);
  if (!payment) throw new Error("This payment was not found.");
  const wasPaid = payslipFigures(slip).status === "paid";
  if (wasPaid && !String(reason).trim()) throw new Error("This payslip is paid and locked. Give a reason for the correction.");
  const payments = (slip.payments || []).filter((item) => item.id !== paymentIdToRemove);
  const saved = await db.entities.Payslip.update(slip.id, {
    payments,
    status: payslipFigures({ ...slip, payments }).status,
    ...(wasPaid ? { correction_reason: reason.trim(), corrections: [...(slip.corrections || []), correctionEntry(`Payment removed: ${reason}`, by)] } : {}),
  });
  if (payment.expense_id === expenseIdFor(slip, payment)) {
    await db.entities.Expense.delete(payment.expense_id).catch((error) => { if (!/not found/i.test(error?.message || "")) throw error; });
  } else if (payment.expense_id) {
    await db.entities.Expense.update(payment.expense_id, { payslip_id: null, payment_id: null });
  }
  return saved;
}

/** Correct a paid payslip: only with a reason, which is kept in its history. */
export async function correctPayslip(slip, changes, reason, { by = "", advances = [], payslips = [] } = {}) {
  const text = String(reason || "").trim();
  if (!text) throw new Error("Give a reason for the correction.");
  const next = { ...slip, ...changes };
  const problem = payslipProblem(next, { advanceLeft: advanceBalance(slip.person_key, advances, payslips, { excludeId: slip.id, includeDrafts: true }).left });
  if (problem) throw new Error(problem);
  const figures = payslipFigures(next);
  if (figures.paid > figures.net) throw new Error("Net pay would be less than what was already paid. Remove a payment first.");
  // The correction is added to the latest list, so two corrections never wipe each other.
  const entry = correctionEntry(text, by);
  return db.entities.Payslip.update(slip.id, { ...changes, status: figures.status, correction_reason: text }, {
    base: slip,
    computed: { corrections: (latest) => [...(latest.corrections || []), entry] },
  });
}

/** Only drafts are deleted (the database refuses the rest). */
export async function deleteDraftPayslip(slip) {
  const current = await db.entities.Payslip.get(slip.id);
  if (!current) return;
  if ((current.status || "draft") !== "draft") throw new Error("Only draft payslips can be deleted.");
  await db.entities.Payslip.delete(slip.id);
}

// --- Advances -------------------------------------------------------------------

/**
 * Record an advance, then its expense: a new one with a fixed id, dated when it
 * was given, or an existing unlinked Payroll expense the admin chose.
 * @returns {{ advance, expenseError }}
 */
export async function recordAdvance(data, { linkExpenseId = "" } = {}) {
  const advance = await db.entities.SalaryAdvance.create(data);
  const expenseId = linkExpenseId || advanceExpenseId(advance);
  const saved = await db.entities.SalaryAdvance.update(advance.id, { expense_id: expenseId });
  try {
    await ensureAdvanceExpense({ ...advance, ...saved, expense_id: expenseId });
    return { advance: saved, expenseError: null };
  } catch (error) {
    return { advance: saved, expenseError: error };
  }
}

/** Make or link an advance's expense. Safe to repeat. Older advances without one get it now. */
export async function ensureAdvanceExpense(advance, { linkExpenseId = "" } = {}) {
  let expenseId = advance.expense_id;
  if (linkExpenseId || !expenseId) {
    expenseId = linkExpenseId || advanceExpenseId(advance);
    await db.entities.SalaryAdvance.update(advance.id, { expense_id: expenseId });
  }
  if (expenseId !== advanceExpenseId(advance)) {
    return db.entities.Expense.update(expenseId, { advance_id: advance.id });
  }
  try {
    return await db.entities.Expense.create(expenseForAdvance(advance));
  } catch (error) {
    if (isNumberTaken(error)) return null; // Already made.
    throw error;
  }
}

/** Delete an advance and its expense (deleted if the advance made it, unlinked if it was an existing one). */
export async function deleteAdvance(advance) {
  await db.entities.SalaryAdvance.delete(advance.id);
  const expenseId = advance.expense_id || advanceExpenseId(advance);
  if (expenseId === advanceExpenseId(advance)) {
    await db.entities.Expense.delete(expenseId).catch((error) => { if (!/not found/i.test(error?.message || "")) throw error; });
  } else {
    await db.entities.Expense.update(expenseId, { advance_id: null });
  }
}

// --- Paying the government --------------------------------------------------------

/** Record a payment of PF, ESI, professional tax or TDS deducted from salaries, as a Payroll expense. */
export async function recordStatutoryPayment(payment) {
  return db.entities.Expense.create(expenseForStatutory(payment));
}
