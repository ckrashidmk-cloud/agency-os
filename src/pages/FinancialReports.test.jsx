import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, failing: [], loaded: [], user: { id: "admin-1", role: "admin" } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => {
      mocks.loaded.push(name);
      if (mocks.failing.includes(name)) throw new Error("offline");
      return mocks.lists[name] || [];
    },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/hooks/useLookups", () => {
  const value = {
    loaded: true,
    users: [{ id: "u1", full_name: "Anu", rate_per_hour: 200 }, { id: "u2", full_name: "Bilal" }],
    clients: [{ id: "c1", company_name: "Kochi Foods" }],
    projects: [],
  };
  return { useLookups: () => value };
});
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import FinancialReports from "./FinancialReports";
import { isAdminOnlyPath } from "@/lib/adminOnlyPages";
import { todayISO } from "@/lib/format";

const today = todayISO();
const renderPage = (path = "/financial-reports") => render(<MemoryRouter initialEntries={[path]}><FinancialReports /></MemoryRouter>);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.failing = [];
  mocks.loaded = [];
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.lists = {
    Invoice: [{ id: "i1", invoice_number: "INV/2026-27/0001", client_id: "c1", status: "sent", currency: "INR", issue_date: today, due_date: today, subtotal: 10000, taxable_amount: 10000, taxes: [], tax_amount: 0, total_amount: 10000, advance_paid: 0, balance_due: 10000 }],
    Income: [{ id: "p1", invoice_id: "i1", client_id: "c1", amount: 4000, tds_amount: 0, date_received: today, currency: "INR" }],
    Expense: [{ id: "e1", amount: 1500, category: "travel", date_incurred: today, description: "Taxi" }],
    TimeLog: [
      { id: "l1", user_id: "u1", task_id: "t1", date: today, duration_minutes: 90, is_billable: true, start_time: "a", end_time: "b" },
      { id: "l2", user_id: "u2", task_id: "t1", date: today, duration_minutes: 60, is_billable: false, start_time: "a", end_time: "b" },
    ],
    Task: [{ id: "t1", title: "Logo", client_id: "c1" }],
  };
});

describe("Reports page", () => {
  it("is admin-only", () => {
    expect(isAdminOnlyPath("/financial-reports")).toBe(true);
  });

  it("shows profit and loss, and a number lists the records behind it", async () => {
    const user = userEvent.setup();
    renderPage();
    const summary = (await screen.findByText("Summary")).closest("section");
    const income = within(summary).getByText("Income (without tax)").closest("tr");
    expect(income).toHaveTextContent("₹4,000.00");
    expect(within(summary).getByText("Net profit").closest("tr")).toHaveTextContent("₹2,500.00");
    await user.click(within(income).getAllByRole("button")[0]);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Payment for INV/2026-27/0001");
    expect(within(dialog).getByRole("link", { name: /Payment for INV\/2026-27\/0001/ })).toHaveAttribute("href", "/invoices/i1");
  });

  it("staff time: billable and non-billable hours, and No staff cost set on client profit", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("tab", { name: "Staff time" }));
    const byPerson = (await screen.findByText("By person")).closest("section");
    expect(within(byPerson).getByText("Anu").closest("tr")).toHaveTextContent("1.50 h");
    expect(within(byPerson).getByText("Bilal").closest("tr")).toHaveTextContent("1.00 h");
    await user.click(screen.getByRole("tab", { name: "Client profit" }));
    expect(await screen.findByText("Incomplete: no staff cost set for Bilal (1 h)")).toBeInTheDocument();
    expect(screen.getByText("No staff cost set")).toBeInTheDocument();
  });

  it("keeps its place in the address, and exports CSV", async () => {
    const user = userEvent.setup();
    const created = [];
    const createObjectURL = vi.fn((blob) => { created.push(blob); return "blob:x"; });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderPage("/financial-reports?report=clients");
    expect(await screen.findByRole("tab", { name: "Income by client" })).toHaveAttribute("aria-selected", "true");
    await screen.findByText("Kochi Foods");
    await user.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(click).toHaveBeenCalled();
    const text = await created[0].text();
    expect(text).toContain("Kochi Foods,10000.00,4000.00,6000.00");
    click.mockRestore();
  });

  it("if invoices fail to load, shows an error with Retry, never zeros; Staff time still works", async () => {
    mocks.failing = ["Invoice"];
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/Couldn’t load invoices/)).toBeInTheDocument();
    expect(screen.queryByText("Net profit")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Staff time" }));
    expect(await screen.findByText("By person")).toBeInTheDocument();
    mocks.failing = [];
    await user.click(screen.getByRole("tab", { name: "Profit and loss" }));
    await user.click(screen.getAllByRole("button", { name: /Retry|Try again/ })[0]);
    await waitFor(() => expect(screen.getByText("Net profit")).toBeInTheDocument());
  });
});
