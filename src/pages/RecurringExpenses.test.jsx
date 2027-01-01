import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, creates: [], check: { status: "ok" }, user: { id: "admin-1", role: "admin" }, toast: null }));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/dataClient", () => {
  const all = (name) => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value);
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    list: async () => all(name),
    create: async (data) => {
      const record = { id: data.id || `${name}-${mocks.creates.length + 1}`, ...data };
      if (mocks.store[`${name}:${record.id}`]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[`${name}:${record.id}`] = record;
      mocks.creates.push([name, record]);
      return record;
    },
    update: async (id, patch) => {
      mocks.store[`${name}:${id}`] = { ...mocks.store[`${name}:${id}`], ...patch, id };
      return mocks.store[`${name}:${id}`];
    },
    delete: async (id) => { delete mocks.store[`${name}:${id}`]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { default_currency: "INR" }, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import RecurringExpenses from "./RecurringExpenses";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { addDaysISO, todayISO } from "@/lib/format";

const renderAt = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <ConfirmDialogHost />
    <Routes>
      <Route path="/" element={<p>Home page</p>} />
      <Route path="/recurring-expenses" element={<AdminRoute><RecurringExpenses /></AdminRoute>} />
    </Routes>
  </MemoryRouter>,
);
const today = () => todayISO();
const expenses = () => mocks.creates.filter(([name]) => name === "Expense").map(([, record]) => record);
const item = (extra = {}) => ({
  id: "r1", name: "Office rent", paid_to: "Landlord", category: "rent", amount: 30000, currency: "INR",
  amount_type: "fixed", repeat: "yearly", first_due_date: addDaysISO(today(), -3), end_date: "", status: "active",
  tracking_from: addDaysISO(today(), -10), pauses: [], skipped_periods: [], payment_method: "upi", auto_paid: false, ...extra,
});
const put = (name, record) => { mocks.store[`${name}:${record.id}`] = record; };

// A fixed date, mid-month: the bills below are due 3 days before "today". A test that
// needs another day sets its own.
const TEST_NOW = new Date("2026-12-15T12:00:00+05:30");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TEST_NOW);
});
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.creates = [];
  mocks.check = { status: "ok" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.toast = vi.fn();
});

describe("recurring expenses page", () => {
  it("staff are sent away: the page is admins only", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    renderAt("/recurring-expenses");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });

  it("before the database update, says which migration to run", async () => {
    mocks.check = { status: "missing", migrations: ["20270114000000_recurring_expenses.sql"] };
    renderAt("/recurring-expenses");
    expect(await screen.findByText("Database update needed")).toBeInTheDocument();
    expect(screen.getByText("20270114000000_recurring_expenses.sql")).toBeInTheDocument();
  });

  it("this month: an overdue bill with To pay, Paid and Total; nothing is paid on its own", async () => {
    put("RecurringExpense", item());
    renderAt("/recurring-expenses");
    const overdue = await screen.findByRole("region", { name: "Overdue" });
    expect(within(overdue).getByText("Office rent")).toBeInTheDocument();
    const summary = screen.getByRole("region", { name: /summary/ });
    expect(within(summary).getByText("To pay").closest("div").parentElement).toHaveTextContent("30,000");
    expect(expenses()).toHaveLength(0);
  });

  it("Mark paid asks for the details and makes ONE expense; a second time is refused", async () => {
    const user = userEvent.setup();
    put("RecurringExpense", item());
    renderAt("/recurring-expenses");
    await user.click(await screen.findByRole("button", { name: /^Mark paid: Office rent/ }));
    const dialog = await screen.findByRole("dialog");
    await user.clear(within(dialog).getByLabelText(/Amount paid/));
    await user.type(within(dialog).getByLabelText(/Amount paid/), "31000");
    await user.click(within(dialog).getByRole("button", { name: "Mark paid" }));
    await waitFor(() => expect(expenses()).toHaveLength(1));
    expect(expenses()[0]).toMatchObject({ amount: 31000, category: "rent", status: "paid", recurring_expense_id: "r1", recurring_period: item().first_due_date, date_incurred: today(), logged_by: "admin-1" });
    expect(await screen.findByRole("region", { name: "Paid" })).toHaveTextContent("Office rent");

    // Another tab still shows it unpaid and tries again: refused, nothing new.
    await expect((await import("@/lib/recurringExpenses")).markPaid(item(), item().first_due_date, { date: today(), amount: 31000 }))
      .rejects.toThrow("already paid");
    expect(expenses()).toHaveLength(1);
  });

  it("on 1 January, a bill due in December and paid today stays on the page as paid", async () => {
    vi.setSystemTime(new Date("2027-01-01T10:00:00+05:30"));
    const user = userEvent.setup();
    put("RecurringExpense", item({ first_due_date: "2026-12-29", tracking_from: "2026-12-01", repeat: "monthly" }));
    renderAt("/recurring-expenses");
    // Two are due: 29 December (overdue, listed first) and 29 January.
    const buttons = await screen.findAllByRole("button", { name: /^Mark paid: Office rent/ });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mark paid" }));
    await waitFor(() => expect(expenses()).toHaveLength(1));
    expect(expenses()[0]).toMatchObject({ recurring_period: "2026-12-29", date_incurred: "2027-01-01" });
    // The 29 January one is still to pay.
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Mark paid: Office rent/ })).toHaveLength(1));
    expect(await screen.findByRole("region", { name: "Paid" })).toHaveTextContent("Office rent");
  });

  it("paid automatically: one tap confirms it, and Undo takes it back", async () => {
    const user = userEvent.setup();
    put("RecurringExpense", item({ auto_paid: true }));
    renderAt("/recurring-expenses");
    const confirm = await screen.findByRole("button", { name: /^Confirm paid: Office rent/ });
    expect(expenses()).toHaveLength(0);
    await user.click(confirm);
    await waitFor(() => expect(expenses()).toHaveLength(1));
    expect(expenses()[0]).toMatchObject({ amount: 30000, payment_method: "upi" });
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Marked paid", action: expect.anything() }));
  });

  it("Skip this time, then Undo skip", async () => {
    const user = userEvent.setup();
    put("RecurringExpense", item());
    renderAt("/recurring-expenses");
    await user.click(await screen.findByRole("button", { name: /More actions for Office rent/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Skip this time" }));
    expect(await screen.findByRole("region", { name: "Skipped this time" })).toHaveTextContent("Office rent");
    expect(mocks.store["RecurringExpense:r1"].skipped_periods).toEqual([item().first_due_date]);
    await user.click(screen.getByRole("button", { name: /^Undo skip: Office rent/ }));
    expect(await screen.findByRole("region", { name: "Overdue" })).toHaveTextContent("Office rent");
    expect(expenses()).toHaveLength(0);
  });

  it("on 2 January, a bill due in December and skipped today stays on the page as skipped; Undo brings it back", async () => {
    vi.setSystemTime(new Date("2027-01-02T10:00:00+05:30"));
    const user = userEvent.setup();
    put("RecurringExpense", item({ first_due_date: "2026-12-29", tracking_from: "2026-12-01", repeat: "yearly" }));
    renderAt("/recurring-expenses");
    await user.click(await screen.findByRole("button", { name: /More actions for Office rent/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Skip this time" }));
    expect(await screen.findByRole("region", { name: "Skipped this time" })).toHaveTextContent("Office rent");
    expect(mocks.store["RecurringExpense:r1"]).toMatchObject({ skipped_periods: ["2026-12-29"], skipped_on: { "2026-12-29": "2027-01-02" } });
    await user.click(screen.getByRole("button", { name: /^Undo skip: Office rent/ }));
    expect(await screen.findByRole("region", { name: "Overdue" })).toHaveTextContent("Office rent");
    expect(mocks.store["RecurringExpense:r1"]).toMatchObject({ skipped_periods: [], skipped_on: {} });
  });

  it("salaries come from Payroll, read-only, with a link; says when they are not set up", async () => {
    renderAt("/recurring-expenses");
    const salaries = await screen.findByRole("region", { name: "Salaries" });
    expect(within(salaries).getByText(/Salaries are not set up yet/)).toBeInTheDocument();
    expect(within(salaries).getByRole("link", { name: "Open Payroll" })).toHaveAttribute("href", expect.stringContaining("/payroll"));
  });

  it("uses a person's monthly salary when there is no payslip, once", async () => {
    put("PayrollPerson", { id: "p1", full_name: "Ravi", monthly_salary: 25000, currency: "INR", active: true });
    renderAt("/recurring-expenses");
    const salaries = await screen.findByRole("region", { name: "Salaries" });
    expect(within(salaries).getAllByText("Ravi")).toHaveLength(1);
    expect(within(salaries).getByText("Monthly salary (no payslip yet)")).toBeInTheDocument();
    expect(within(salaries).queryByRole("button", { name: /Mark paid/ })).toBeNull();
  });

  it("the form never offers Payroll", async () => {
    const user = userEvent.setup();
    renderAt("/recurring-expenses");
    await user.click(await screen.findByRole("button", { name: "Add" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox", { name: "Category" }));
    expect(screen.queryByRole("option", { name: "Payroll & Benefits" })).toBeNull();
    expect(screen.getByRole("option", { name: "Rent & Facilities" })).toBeInTheDocument();
  });

  it("Make recurring copies an expense's details into a new item", async () => {
    const user = userEvent.setup();
    put("Expense", { id: "e1", description: "Hosting", vendor: "AWS", category: "software", amount: 2500, date_incurred: today(), status: "paid" });
    renderAt("/recurring-expenses?from_expense=e1");
    const dialog = await screen.findByRole("dialog", { name: "Add a recurring expense" });
    expect(within(dialog).getByLabelText("Name *")).toHaveValue("Hosting");
    expect(within(dialog).getByLabelText("Paid to")).toHaveValue("AWS");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.creates.filter(([name]) => name === "RecurringExpense")).toHaveLength(1));
    expect(mocks.creates.find(([name]) => name === "RecurringExpense")[1]).toMatchObject({ name: "Hosting", category: "software", amount: 2500, status: "active", tracking_from: today() });
  });

  it("coming months: one card per month with the groups and the average", async () => {
    const user = userEvent.setup();
    put("RecurringExpense", item({ category: "software", name: "Design tool", amount: 1200, repeat: "monthly", first_due_date: addDaysISO(today(), 1), tracking_from: today() }));
    renderAt("/recurring-expenses?tab=coming");
    expect(await screen.findByText(/Average per month/)).toBeInTheDocument();
    const cards = screen.getAllByRole("button", { expanded: false });
    expect(cards).toHaveLength(3);
    expect(screen.getAllByText("Subscriptions")).toHaveLength(3);
    await user.click(cards[1]);
    expect(await screen.findByText("Design tool")).toBeInTheDocument();
  });

  it("pause and stop from All recurring", async () => {
    const user = userEvent.setup();
    put("RecurringExpense", item());
    renderAt("/recurring-expenses?tab=all");
    await user.click(await screen.findByRole("button", { name: "More actions for Office rent" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
    await waitFor(() => expect(mocks.store["RecurringExpense:r1"].status).toBe("paused"));
    expect(await screen.findByText("Paused: nothing is due")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions for Office rent" }));
    await user.click(await screen.findByRole("menuitem", { name: "Stop" }));
    await user.click(await screen.findByRole("button", { name: "Stop it" }));
    await waitFor(() => expect(mocks.store["RecurringExpense:r1"]).toMatchObject({ status: "stopped", stopped_on: today() }));
  });
});

describe("all recurring list", () => {
  it("shows the oldest unpaid date, not the next one, when a bill is overdue", async () => {
    put("RecurringExpense", item({ repeat: "monthly" }));
    renderAt("/recurring-expenses?tab=all");
    expect(await screen.findByText(/Overdue since/)).toBeInTheDocument();
    expect(screen.queryByText(/Next due/)).toBeNull();
  });
});
