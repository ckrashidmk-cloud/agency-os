import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

// Each list is a function, so a test can keep it loading, make it fail, or let it load.
const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin" } }));
const never = () => new Promise(() => {});
const ok = (value) => () => Promise.resolve(value);
const fail = () => Promise.reject(new Error("network down"));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: () => (mocks.lists[name] || ok([]))(),
    filter: async () => ({ items: [] }),
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({
  staffInvitationService: { list: () => (mocks.lists.Invitations || ok([]))(), listMembers: async () => [] },
}));
vi.mock("@/lib/remoteWorkService", () => ({
  remoteWorkService: { listProfiles: async () => [], listAvailability: async () => [], getSettings: async () => ({}) },
}));
vi.mock("@/lib/authService", () => ({ authService: {} }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/clients/ClientDialog", () => ({ default: () => null }));
vi.mock("@/components/clients/DeleteClientDialog", () => ({ default: () => null }));
vi.mock("@/components/income/IncomeDialog", () => ({ default: () => null }));
vi.mock("@/components/expenses/ExpenseDialog", () => ({ default: () => null }));
vi.mock("recharts", () => {
  const Pass = ({ children }) => <div>{children}</div>;
  return { ResponsiveContainer: Pass, BarChart: Pass, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, Legend: () => null, Bar: () => null };
});

import Dashboard from "./Dashboard";
import Staff from "./Staff";
import Clients from "./Clients";
import Invoices from "./Invoices";
import Financials from "./Financials";

const renderPage = (Page) => render(<MemoryRouter><Page /></MemoryRouter>);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.lists = {};
  mocks.user = { id: "admin-1", role: "admin" };
});

describe("pages never show 0 or an empty message before data has loaded", () => {
  it("Dashboard shows placeholders, not 0 or 'No overdue tasks', while loading", () => {
    mocks.lists = { Project: never, Task: never, TimeLog: never, Invoice: never, User: never, SocialPost: never };
    renderPage(Dashboard);
    expect(screen.getAllByText("Loading").length).toBeGreaterThan(0);
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.queryByText(/No overdue tasks/)).not.toBeInTheDocument();
    expect(screen.queryByText("No active projects")).not.toBeInTheDocument();
  });

  it("Staff shows placeholders, not 0 or 'No invitations', while loading", () => {
    mocks.lists = { User: never };
    renderPage(Staff);
    expect(screen.getByRole("status", { name: "Loading staff summary" })).toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.queryByText("No invitations have been sent.")).not.toBeInTheDocument();
  });

  it("Clients shows placeholders, not 'Total: 0' or 'No clients yet', while loading", () => {
    mocks.lists = { Client: never };
    renderPage(Clients);
    expect(screen.getByRole("status", { name: "Loading clients" })).toBeInTheDocument();
    expect(screen.queryByText("Total:")).not.toBeInTheDocument();
    expect(screen.queryByText("No clients yet")).not.toBeInTheDocument();
  });

  it("Invoices shows placeholders, not 0 or 'No invoices yet', while loading", () => {
    mocks.lists = { Invoice: never, Task: never };
    renderPage(Invoices);
    expect(screen.getByRole("status", { name: "Loading invoices" })).toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.queryByText("No invoices yet")).not.toBeInTheDocument();
  });

  it("Financials shows placeholders, not ₹0 or 'No expenses found', while loading", () => {
    mocks.lists = { Expense: never, Invoice: never, Income: never };
    renderPage(Financials);
    expect(screen.getByRole("status", { name: "Loading chart" })).toBeInTheDocument();
    expect(screen.queryByText(/₹0|\$0/)).not.toBeInTheDocument();
    expect(screen.queryByText("No expenses found")).not.toBeInTheDocument();
  });
});

describe("a failed load shows an error with Retry, not 0", () => {
  it("Dashboard: everything failed", async () => {
    mocks.lists = { Project: fail, Task: fail, TimeLog: fail, Invoice: fail, Income: fail, User: fail, SocialPost: fail, Invitations: fail, Proposal: fail };
    renderPage(Dashboard);
    expect(await screen.findByText(/Couldn’t load the dashboard/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("Active Projects")).not.toBeInTheDocument();
  });

  it("Dashboard: one list failed shows — for its numbers and keeps the rest", async () => {
    mocks.lists = { Project: ok([{ id: "p1", name: "Site", status: "active" }]), Invoice: fail };
    renderPage(Dashboard);
    const pending = (await screen.findAllByText("Pending Invoices"))[0].closest("div.rounded-xl");
    expect(await within(pending).findByText("Couldn’t load")).toBeInTheDocument();
    expect(within(pending).queryByText(/0/)).not.toBeInTheDocument();
    expect(screen.getByText(/Pending Invoices couldn’t be loaded/)).toBeInTheDocument();
    expect(screen.queryByText("No pending invoices")).not.toBeInTheDocument();
    expect(screen.getAllByText("Site").length).toBeGreaterThan(0);
  });

  it("Staff: shows the error and Retry, and loads on Retry", async () => {
    let calls = 0;
    mocks.lists = { User: () => (calls++ === 0 ? fail() : Promise.resolve([{ id: "u1", full_name: "Asha Nair", status: "active" }])) };
    const user = userEvent.setup();
    renderPage(Staff);
    expect(await screen.findByText(/Couldn’t load staff records/)).toBeInTheDocument();
    expect(screen.queryByText("Total Staff")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    // Also listed under "Working now".
    expect((await screen.findAllByText("Asha Nair")).length).toBeGreaterThan(0);
    expect(screen.getByText("Total Staff")).toBeInTheDocument();
  });

  it("Clients: shows the error and Retry instead of 'No clients yet'", async () => {
    mocks.lists = { Client: fail };
    renderPage(Clients);
    expect(await screen.findByText(/Couldn’t load clients/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("No clients yet")).not.toBeInTheDocument();
  });

  it("Invoices: invoices failing shows the error; otherwise the invoices show", async () => {
    mocks.lists = { Invoice: fail, Task: ok([]) };
    const { unmount } = renderPage(Invoices);
    expect(await screen.findByText(/Couldn’t load invoices/)).toBeInTheDocument();
    expect(screen.queryByText("No invoices yet")).not.toBeInTheDocument();
    unmount();

    // The list no longer needs tasks (the invoice page loads what it needs).
    mocks.lists = { Invoice: ok([{ id: "i1", invoice_number: "INV-7", status: "sent", total_amount: 100 }]), Task: fail };
    renderPage(Invoices);
    expect(await screen.findByText("INV-7")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t load:/)).not.toBeInTheDocument();
  });

  it("Financials: everything failed shows one error; expenses failing shows — for expenses and profit", async () => {
    mocks.lists = { Expense: fail, Invoice: fail, Income: fail };
    const { unmount } = renderPage(Financials);
    expect(await screen.findByText(/Couldn’t load financial records/)).toBeInTheDocument();
    unmount();

    mocks.lists = { Expense: fail, Invoice: ok([]), Income: ok([]) };
    renderPage(Financials);
    const net = (await screen.findByText("Net Profit")).closest("div.rounded-xl");
    expect(within(net).getByText("Couldn’t load")).toBeInTheDocument();
    expect(screen.getByText(/Couldn’t load expenses/)).toBeInTheDocument();
    expect(screen.queryByText("No expenses found")).not.toBeInTheDocument();
  });
});
