import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ store: {}, calls: [], failNextExpense: false, rpc: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...args) => mocks.rpc(...args) }, isSupabaseConfigured: true, isDevelopmentAuthBypass: false }));
vi.mock("@/lib/dataClient", () => {
  const key = (name, id) => `${name}:${id}`;
  const taken = () => Object.assign(new Error("duplicate key value"), { code: "23505" });
  const entity = (name) => ({
    get: async (id) => mocks.store[key(name, id)] || null,
    create: async (data) => {
      mocks.calls.push(["create", name, data.id]);
      if (name === "Expense" && mocks.failNextExpense) { mocks.failNextExpense = false; throw new Error("offline"); }
      const id = data.id || `${name}-${mocks.calls.length}`;
      if (mocks.store[key(name, id)]) throw taken();
      // The database rule: one payslip per person and month, whatever the id.
      if (name === "Payslip" && Object.entries(mocks.store).some(([k, v]) => k.startsWith("Payslip:") && v.person_key === data.person_key && v.month === data.month)) throw taken();
      mocks.store[key(name, id)] = { ...data, id };
      return mocks.store[key(name, id)];
    },
    // Like the real client: `computed` fields are worked out from the latest copy.
    update: async (id, patch, options = {}) => {
      mocks.calls.push(["update", name, id, patch]);
      const latest = mocks.store[key(name, id)] || { id };
      const computed = Object.fromEntries(Object.entries(options.computed || {}).map(([field, make]) => [field, make(latest)]));
      mocks.store[key(name, id)] = { ...latest, ...patch, ...computed };
      return mocks.store[key(name, id)];
    },
    delete: async (id) => { mocks.calls.push(["delete", name, id]); delete mocks.store[key(name, id)]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import { approvePayslip, correctPayslip, deleteAdvance, deleteDraftPayslip, ensureAdvanceExpense, ensureExpense, recordAdvance, recordSalaryPayment, recordStatutoryPayment, removeSalaryPayment, savePayslip, startMonth } from "./payrollActions";
import { payrollPeople, payslipFigures } from "./payroll";

const people = payrollPeople(
  [{ id: "u1", full_name: "Anu", role: "user", status: "active", monthly_salary: 30000 }],
  [{ id: "p1", full_name: "Deepa", monthly_salary: 18000, active: true }],
);
const slips = () => Object.entries(mocks.store).filter(([k]) => k.startsWith("Payslip:")).map(([, v]) => v);
const expenses = () => Object.entries(mocks.store).filter(([k]) => k.startsWith("Expense:")).map(([, v]) => v);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.calls = [];
  mocks.failNextExpense = false;
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: "PS/2026-27/0001", error: null });
});

async function approvedSlip() {
  await startMonth("2026-12", people, []);
  const slip = slips().find((item) => item.person_key === "user:u1");
  return approvePayslip(slip);
}

describe("starting a month", () => {
  it("makes one draft per person; a second click or a second tab makes no more", async () => {
    const first = await startMonth("2026-12", people, []);
    expect(first.created).toHaveLength(2);
    // Started again from a stale list (another tab): the database refuses duplicates.
    const again = await startMonth("2026-12", people, []);
    expect(again).toMatchObject({ created: [], skipped: 2, failed: [] });
    // And from a fresh list, nobody is tried twice.
    const fresh = await startMonth("2026-12", people, slips());
    expect(fresh).toMatchObject({ created: [], skipped: 2 });
    expect(slips()).toHaveLength(2);
    expect(mocks.store["PayrollRun:payroll-run-2026-12"]).toBeTruthy();
  });
});

describe("approving and paying", () => {
  it("approving numbers the payslip from the locked counter", async () => {
    const slip = await approvedSlip();
    expect(mocks.rpc).toHaveBeenCalledWith("next_payslip_number", { prefix: "PS", pay_month: "2026-12-01" });
    expect(slip).toMatchObject({ status: "approved", payslip_number: "PS/2026-27/0001" });
  });

  it("part payment, then the rest: paid; one expense per payment, never twice", async () => {
    let slip = await approvedSlip();
    let result = await recordSalaryPayment(slip, { date: "2026-12-31", amount: 10000, method: "upi" });
    expect(result.expenseError).toBeNull();
    expect(payslipFigures(result.slip).status).toBe("part_paid");
    slip = result.slip;
    result = await recordSalaryPayment(slip, { date: "2027-01-02", amount: 20000, method: "bank_transfer", reference: "UTR1" });
    expect(result.slip.status).toBe("paid");
    expect(expenses().map((expense) => [expense.amount, expense.date_incurred, expense.category])).toEqual([[10000, "2026-12-31", "payroll"], [20000, "2027-01-02", "payroll"]]);
    // Recording the same expense again changes nothing.
    await ensureExpense(result.slip, result.payment);
    expect(expenses()).toHaveLength(2);
  });

  it("links an existing Payroll expense instead of making a new one", async () => {
    mocks.store["Expense:e1"] = { id: "e1", category: "payroll", amount: 30000, date_incurred: "2026-12-31" };
    const slip = await approvedSlip();
    const { slip: saved } = await recordSalaryPayment(slip, { date: "2026-12-31", amount: 30000 }, { linkExpenseId: "e1" });
    expect(expenses()).toEqual([expect.objectContaining({ id: "e1", payslip_id: saved.id })]);
    expect(saved.payments[0].expense_id).toBe("e1");
    // Removing that payment needs a reason (the payslip is paid) and only unlinks the expense.
    await expect(removeSalaryPayment(saved, saved.payments[0].id)).rejects.toThrow("Give a reason");
    await removeSalaryPayment(saved, saved.payments[0].id, { reason: "Paid twice by mistake" });
    expect(mocks.store["Expense:e1"]).toMatchObject({ payslip_id: null, payment_id: null });
    expect(mocks.store[`Payslip:${saved.id}`]).toMatchObject({ status: "approved", correction_reason: "Paid twice by mistake" });
  });

  it("if the expense fails, the payment is kept and the expense can be retried", async () => {
    const slip = await approvedSlip();
    mocks.failNextExpense = true;
    const result = await recordSalaryPayment(slip, { date: "2026-12-31", amount: 5000 });
    expect(result.expenseError).toBeTruthy();
    expect(expenses()).toHaveLength(0);
    await ensureExpense(result.slip, result.payment);
    expect(expenses()).toHaveLength(1);
  });
});

describe("locks and corrections", () => {
  it("a paid payslip is not edited without a reason; a correction keeps its history", async () => {
    const slip = await approvedSlip();
    const { slip: paid } = await recordSalaryPayment(slip, { date: "2026-12-31", amount: 30000 });
    await expect(savePayslip(paid, { bonus: 500 })).rejects.toThrow("paid and locked");
    await expect(correctPayslip(paid, { bonus: 500 }, "")).rejects.toThrow("Give a reason");
    const corrected = await correctPayslip(paid, { bonus: 500 }, "Festival bonus missed", { by: "admin@example.test" });
    expect(corrected).toMatchObject({ bonus: 500, status: "part_paid", correction_reason: "Festival bonus missed" });
    expect(corrected.corrections).toEqual([expect.objectContaining({ reason: "Festival bonus missed", by: "admin@example.test" })]);
  });

  it("net pay cannot drop below what was paid", async () => {
    const slip = await approvedSlip();
    const { slip: part } = await recordSalaryPayment(slip, { date: "2026-12-31", amount: 25000 });
    await expect(savePayslip(part, { pf: 6000 })).rejects.toThrow("less than what was already paid");
  });

  it("only drafts are deleted", async () => {
    await startMonth("2026-12", people, []);
    const [first, second] = slips();
    await approvePayslip(first);
    await expect(deleteDraftPayslip(first)).rejects.toThrow("Only draft payslips can be deleted.");
    await deleteDraftPayslip(second);
    expect(slips()).toHaveLength(1);
  });

  it("refuses recovering more advance than is left", async () => {
    await startMonth("2026-12", people, []);
    const slip = slips()[0];
    await expect(savePayslip(slip, { advance_recovered: 5000 }, { advances: [{ person_key: slip.person_key, amount: 3000 }] })).rejects.toThrow("Only ₹3,000.00 of salary advances is left");
  });
});

describe("salary advances are expenses, counted once", () => {
  const advanceFor = (amount, date = "2026-12-05") => ({ person_key: "user:u1", person_name: "Anu", user_id: "u1", currency: "INR", date, amount, note: "" });

  it("3,000 advance + 7,000 net pay = 10,000 total expense", async () => {
    const { advance } = await recordAdvance(advanceFor(3000));
    await startMonth("2026-12", people, []);
    let slip = slips().find((item) => item.person_key === "user:u1");
    slip = await savePayslip(slip, { base_salary: 10000, advance_recovered: 3000 }, { advances: [advance], payslips: slips() });
    slip = await approvePayslip(slip, { advances: [advance], payslips: slips() });
    expect(payslipFigures(slip).net).toBe(7000);
    await recordSalaryPayment(slip, { date: "2026-12-31", amount: 7000 });
    expect(expenses().map((expense) => [expense.amount, expense.date_incurred])).toEqual([[3000, "2026-12-05"], [7000, "2026-12-31"]]);
    expect(expenses().reduce((sum, expense) => sum + expense.amount, 0)).toBe(10000);
  });

  it("an advance's expense has a fixed id, dated when given, and is never made twice", async () => {
    const { advance } = await recordAdvance(advanceFor(2500));
    await ensureAdvanceExpense(advance);
    await ensureAdvanceExpense(advance);
    expect(expenses()).toEqual([expect.objectContaining({ id: `payroll-advance-${advance.id}`, amount: 2500, date_incurred: "2026-12-05", category: "payroll", advance_id: advance.id })]);
  });

  it("deleting the advance removes its expense", async () => {
    const { advance } = await recordAdvance(advanceFor(2500));
    await deleteAdvance(advance);
    expect(expenses()).toEqual([]);
    expect(mocks.store[`SalaryAdvance:${advance.id}`]).toBeUndefined();
  });

  it("can link an expense already logged instead; deleting the advance then only unlinks it", async () => {
    mocks.store["Expense:e1"] = { id: "e1", category: "payroll", amount: 2500, date_incurred: "2026-12-05" };
    const { advance } = await recordAdvance(advanceFor(2500), { linkExpenseId: "e1" });
    expect(expenses()).toEqual([expect.objectContaining({ id: "e1", advance_id: advance.id })]);
    await deleteAdvance(advance);
    expect(expenses()).toEqual([expect.objectContaining({ id: "e1", advance_id: null })]);
  });

  it("an older advance without an expense gets one when asked, once", async () => {
    mocks.store["SalaryAdvance:old"] = { id: "old", ...advanceFor(1000, "2026-10-01") };
    await ensureAdvanceExpense(mocks.store["SalaryAdvance:old"]);
    await ensureAdvanceExpense(mocks.store["SalaryAdvance:old"]);
    expect(expenses()).toHaveLength(1);
    expect(mocks.store["SalaryAdvance:old"].expense_id).toBe("payroll-advance-old");
  });

  it("if the expense fails, the advance is kept and can be retried", async () => {
    mocks.failNextExpense = true;
    const { advance, expenseError } = await recordAdvance(advanceFor(500));
    expect(expenseError).toBeTruthy();
    expect(expenses()).toHaveLength(0);
    await ensureAdvanceExpense(advance);
    expect(expenses()).toHaveLength(1);
  });

  it("paying PF to the government is a Payroll expense for that month", async () => {
    await recordStatutoryPayment({ type: "pf", month: "2026-12", date: "2027-01-15", amount: 1800, reference: "CH-1" });
    expect(expenses()).toEqual([expect.objectContaining({ category: "payroll", amount: 1800, date_incurred: "2027-01-15", statutory_type: "pf", statutory_month: "2026-12", description: "PF for December 2026 paid to the government" })]);
  });
});
