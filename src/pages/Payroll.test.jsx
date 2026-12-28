import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, check: { status: "ok" }, user: { id: "admin-1", role: "admin" }, rpc: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...args) => mocks.rpc(...args) }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/dataClient", () => {
  const key = (name, id) => `${name}:${id}`;
  const entity = (name) => ({
    list: async () => Object.entries(mocks.store).filter(([k]) => k.startsWith(`${name}:`)).map(([, v]) => v),
    get: async (id) => mocks.store[key(name, id)] || null,
    create: async (data) => {
      const id = data.id || `${name}-${Object.keys(mocks.store).length + 1}`;
      if (mocks.store[key(name, id)]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[key(name, id)] = { ...data, id };
      return mocks.store[key(name, id)];
    },
    update: async (id, patch) => { mocks.store[key(name, id)] = { ...mocks.store[key(name, id)], ...patch }; return mocks.store[key(name, id)]; },
    delete: async (id) => { delete mocks.store[key(name, id)]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { default_currency: "INR" }, isModuleEnabled: () => true, loading: false }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Payroll from "./Payroll";
import { StaffRoute } from "@/components/WorkspaceRouteGuard";
import { monthISO } from "@/lib/format";

const month = monthISO();
const renderAt = (path = "/payroll") => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route element={<StaffRoute />}><Route path="/payroll" element={<Payroll />} /></Route>
      <Route path="/portal/jobs" element={<p>Customer portal</p>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.check = { status: "ok" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: "PS/2026-27/0001", error: null });
  mocks.store = {
    "User:u1": { id: "u1", full_name: "Anu", role: "user", status: "active", monthly_salary: 30000, payment_method: "upi" },
    "User:admin-1": { id: "admin-1", full_name: "Owner", role: "admin", status: "active" },
    "PayrollPerson:p1": { id: "p1", full_name: "Deepa", monthly_salary: 18000, active: true },
  };
});

describe("Payroll: admin", () => {
  it("before the migration runs: Database update needed, and nothing is loaded or saved", async () => {
    mocks.check = { status: "missing", migrations: ["20270110000000_payroll.sql"] };
    renderAt();
    expect(await screen.findByText("Database update needed")).toBeInTheDocument();
    expect(screen.getByText("20270110000000_payroll.sql")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start payroll/ })).not.toBeInTheDocument();
  });

  it("starts the month once, even with a double click, with every statutory amount empty", async () => {
    const user = userEvent.setup();
    renderAt(`/payroll?month=${month}`);
    const start = await screen.findByRole("button", { name: /Start payroll/ });
    await user.dblClick(start);
    await waitFor(() => expect(Object.keys(mocks.store).filter((k) => k.startsWith("Payslip:"))).toHaveLength(2));
    const anu = mocks.store[`Payslip:payslip-${month}-user-u1`];
    expect(anu).toMatchObject({ base_salary: 30000, pf: 0, esi: 0, professional_tax: 0, tds: 0, status: "draft", user_id: "u1" });
    expect(await screen.findByText("Anu")).toBeInTheDocument();
  });

  it("People lists staff with a login and people without one", async () => {
    renderAt("/payroll?tab=people");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Deepa").closest("tr")).toHaveTextContent("No login");
    expect(within(table).getByText("Anu").closest("tr")).toHaveTextContent("₹30,000.00");
    expect(within(table).getByText("Owner").closest("tr")).toHaveTextContent("No salary set");
  });
});

describe("Payroll: advances and the government", () => {
  it("an older advance with no expense says so, and recording it adds one Payroll expense", async () => {
    mocks.store["SalaryAdvance:a1"] = { id: "a1", person_key: "user:u1", person_name: "Anu", currency: "INR", date: "2026-10-01", amount: 3000 };
    const user = userEvent.setup();
    renderAt("/payroll?tab=advances");
    await user.click(await screen.findByRole("button", { name: "Not counted as an expense yet: record it" }));
    await waitFor(() => expect(mocks.store["Expense:payroll-advance-a1"]).toMatchObject({ amount: 3000, date_incurred: "2026-10-01", category: "payroll" }));
    expect(await screen.findByText("Counted as a Payroll expense")).toBeInTheDocument();
  });

  it("Government lists what was deducted and is still to be paid, and records a payment as an expense", async () => {
    mocks.store["Payslip:s1"] = { id: "s1", person_key: "user:u1", person_name: "Anu", month: "2026-12", status: "paid", currency: "INR", base_salary: 30000, pf: 1800, tds: 500, payments: [{ amount: 27700 }] };
    const user = userEvent.setup();
    renderAt("/payroll?tab=government");
    const section = await screen.findByRole("region", { name: "Deductions for December 2026" });
    expect(section).toHaveTextContent("₹2,300.00 still to pay");
    await user.click(within(section).getByRole("button", { name: "Record PF payment for December 2026" }));
    expect(await screen.findByLabelText(/Amount/)).toHaveValue(1800);
    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(Object.values(mocks.store).find((record) => record.statutory_type === "pf")).toMatchObject({ amount: 1800, statutory_month: "2026-12", category: "payroll" }));
    expect(await screen.findByText("₹500.00 still to pay")).toBeInTheDocument();
  });
});

describe("Payroll: staff and customers", () => {
  it("staff see only their own approved and paid payslips, never drafts or anyone else's", async () => {
    mocks.user = { id: "u1", role: "user" };
    mocks.store[`Payslip:mine`] = { id: "mine", user_id: "u1", person_name: "Anu", month: "2026-11", status: "paid", payslip_number: "PS/2026-27/0007", base_salary: 30000, payments: [{ amount: 30000 }] };
    mocks.store[`Payslip:draft`] = { id: "draft", user_id: "u1", person_name: "Anu", month: "2026-12", status: "draft", base_salary: 30000 };
    mocks.store[`Payslip:other`] = { id: "other", user_id: "u9", person_name: "Someone else", month: "2026-11", status: "paid", base_salary: 99000 };
    renderAt();
    const list = await screen.findByRole("list", { name: "My payslips" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("November 2026");
    expect(list).toHaveTextContent("PS/2026-27/0007");
    expect(screen.queryByText(/Someone else|99,000/)).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "People" })).not.toBeInTheDocument();
  });

  it("customers are sent to the customer portal", async () => {
    mocks.user = { id: "c1", role: "customer" };
    renderAt();
    expect(await screen.findByText("Customer portal")).toBeInTheDocument();
  });
});

describe("Payroll on phones", () => {
  const asPhone = (matches) => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({ matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  };
  afterEach(() => { delete window.matchMedia; });

  it("shows each payslip as a card with its figures and actions, with no table", async () => {
    asPhone(true);
    mocks.store[`Payslip:ps1`] = { id: "ps1", person_key: "user:u1", person_name: "Anu", user_id: "u1", month, currency: "INR", status: "approved", base_salary: 30000, payslip_number: "PS/2026-27/0001", payments: [] };
    renderAt(`/payroll?month=${month}`);
    const card = (await screen.findByText("Anu")).closest("li");
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(card).getByText("Net pay")).toBeInTheDocument();
    expect(within(card).getByText("PS/2026-27/0001")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /Record payment/ })).toBeInTheDocument();
  });

  it("shows each person as a card", async () => {
    asPhone(true);
    renderAt("/payroll?tab=people");
    const card = (await screen.findByText("Deepa")).closest("li");
    expect(screen.queryByRole("table")).toBeNull();
    expect(card).toHaveTextContent("No login");
    expect(within(card).getByRole("button", { name: "Salary setup for Deepa" })).toBeInTheDocument();
  });

  it("the tabs scroll inside their own row, and table boxes keep hidden labels inside them", async () => {
    asPhone(false);
    renderAt("/payroll?tab=people");
    expect(await screen.findByRole("tablist", { name: "Payroll" })).toHaveClass("overflow-x-auto", "max-w-full");
    // Without "relative", the hidden "Actions" heading is placed against the page and widens it.
    expect((await screen.findByRole("table")).parentElement).toHaveClass("relative", "overflow-x-auto");
  });
});
