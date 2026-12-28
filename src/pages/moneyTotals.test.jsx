// Totals and charts count every record, not only the latest 200 or 500; project
// expenses count in the workspace currency; "Billable hours" on the Dashboard.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin", full_name: "Asha" } }));

// Like the real client: list(orderBy, limit) sorts, then keeps the first `limit`.
vi.mock("@/lib/dataClient", () => {
  const sortRows = (rows, orderBy) => {
    if (!orderBy) return rows;
    const field = orderBy.replace(/^-/, "");
    const sorted = [...rows].sort((a, b) => String(a[field] ?? "").localeCompare(String(b[field] ?? "")));
    return orderBy.startsWith("-") ? sorted.reverse() : sorted;
  };
  const entity = (name) => ({
    list: async (orderBy, limit) => {
      const rows = sortRows(mocks.lists[name] || [], orderBy);
      return limit ? rows.slice(0, limit) : rows;
    },
    filter: async () => ({ items: [] }),
    aggregate: async () => ({ rows: [] }),
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({ staffInvitationService: { list: async () => [], listMembers: async () => [] } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], services: [], userMap: {}, clientMap: {}, projectMap: {}, loaded: true }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/income/IncomeDialog", () => ({ default: () => null }));
vi.mock("@/components/expenses/ExpenseDialog", () => ({ default: () => null }));
vi.mock("@/components/projects/ProjectDialog", () => ({ default: () => null }));
vi.mock("@/components/projects/CustomerRequestsPanel", () => ({ default: () => null }));
vi.mock("recharts", () => {
  const Pass = ({ children }) => <div>{children}</div>;
  // The chart's months, readable by the test.
  const BarChart = ({ data, children }) => <div><pre data-testid="chart-data">{JSON.stringify(data)}</pre>{children}</div>;
  return { ResponsiveContainer: Pass, BarChart, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, Legend: () => null, Bar: () => null };
});

import { addMonthsISO, monthISO } from "@/lib/format";
import Financials from "./Financials";
import Dashboard from "./Dashboard";
import Projects from "./Projects";

// Each test renders a page with about 900 records: slow when the whole suite runs at once.
vi.setConfig({ testTimeout: 45000 });

const december = monthISO();
const november = addMonthsISO(december, -1);
const renderPage = (Page) => render(<MemoryRouter><Page /></MemoryRouter>);
const statValue = async (label) => (await screen.findAllByText(label))[0].closest("div.rounded-xl").textContent;
const chart = async () => JSON.parse((await screen.findByTestId("chart-data")).textContent);

/** December (the real books): income ₹1,10,000, expenses ₹47,700, profit ₹62,300. */
function decemberBooks() {
  const expenses = [
    ...Array.from({ length: 39 }, (_, n) => ({ id: `dec-e${n}`, amount: 900, category: "software", date_incurred: `${december}-${String((n % 27) + 1).padStart(2, "0")}` })),
    { id: "dec-rent", amount: 3100, category: "rent", date_incurred: `${december}-02` },
    // Added on 28 December: ₹9,500 of real expenses.
    { id: "dec-freelancer", amount: 7000, category: "contractors", date_incurred: `${december}-28` },
    { id: "dec-internet", amount: 2500, category: "utilities", date_incurred: `${december}-28` },
  ];
  const income = [
    { id: "dec-i1", amount: 50000, date_received: `${december}-05`, source: "client_payment" },
    { id: "dec-i2", amount: 40000, date_received: `${december}-12`, source: "client_payment" },
    { id: "dec-i3", amount: 20000, date_received: `${december}-20`, source: "client_payment" },
  ];
  return { expenses, income };
}

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  const { expenses, income } = decemberBooks();
  mocks.lists = {
    Expense: [
      ...expenses,
      // November: 250 small expenses, ₹100 each. The old 200 limit cut most of them off.
      ...Array.from({ length: 250 }, (_, n) => ({ id: `nov-e${n}`, amount: 100, category: "other", date_incurred: `${november}-${String((n % 28) + 1).padStart(2, "0")}` })),
    ],
    Income: [
      ...income,
      // November: 600 income entries, ₹10 each. The old 500 limit cut some off.
      ...Array.from({ length: 600 }, (_, n) => ({ id: `nov-i${n}`, amount: 10, date_received: `${november}-${String((n % 28) + 1).padStart(2, "0")}`, source: "other" })),
    ],
    Invoice: [],
  };
});

describe("Financials totals use every record", () => {
  it("December stays income ₹1,10,000, expenses ₹47,700, profit ₹62,300", async () => {
    renderPage(Financials);
    const label = new Date(`${december}-15T12:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" });
    expect(await statValue(`Income · ${label}`)).toContain("1,10,000");
    expect(await statValue(`Expenses · ${label}`)).toContain("47,700");
    expect(await statValue("Net Profit")).toContain("62,300");
  });

  it("the chart counts all 250 November expenses and all 600 November income entries", async () => {
    renderPage(Financials);
    const months = await chart();
    const nov = months.find((month) => month.key === november);
    expect(nov.expenses).toBe(25000);
    expect(nov.income).toBe(6000);
    // It starts at the first month with data, not six months back.
    expect(months.map((month) => month.key)).toEqual([november, december]);
  });

  it("the expense table shows the latest 200 and says the totals include all", async () => {
    renderPage(Financials);
    expect(await screen.findByText("Showing the latest 200 of 292 expenses. Totals and the chart include all of them.")).toBeInTheDocument();
    expect(screen.getByText("Showing the latest 200 of 603 income entries. Totals and the chart include all of them.")).toBeInTheDocument();
  });
});

describe("Dashboard", () => {
  it("Unbilled hours counts every billable log not on an invoice (250 hours, not the latest 200)", async () => {
    mocks.lists.TimeLog = [
      ...Array.from({ length: 250 }, (_, n) => ({ id: `log${n}`, user_id: "u1", is_billable: true, duration_minutes: 60, end_time: `${december}-01T10:00:00Z`, created_date: `${december}-01T${String(n % 24).padStart(2, "0")}:00:00Z` })),
      // Not counted: on an invoice, marked as already invoiced, not billable, still running.
      { id: "on-invoice", is_billable: true, duration_minutes: 600, end_time: `${december}-02T10:00:00Z`, invoice_id: "inv-1" },
      { id: "billed-before", is_billable: true, duration_minutes: 600, end_time: `${december}-02T10:00:00Z`, already_invoiced: true },
      { id: "internal", is_billable: false, duration_minutes: 600, end_time: `${december}-02T10:00:00Z` },
      { id: "running", is_billable: true, duration_minutes: 600, start_time: `${december}-02T10:00:00Z` },
    ];
    renderPage(Dashboard);
    const card = await vi.waitFor(async () => {
      const text = await statValue("Unbilled hours");
      expect(text).toContain("250h");
      return text;
    }, { timeout: 8000 });
    expect(card).toContain("Billable, not on an invoice yet");
    expect(screen.queryByText("Billable hours")).toBeNull();
  });
});

describe("Projects", () => {
  it("adds foreign-currency expenses by their converted amount and names the one without a rate", async () => {
    mocks.lists = {
      Project: [{ id: "p1", name: "Website", budget: 50000, status: "active", created_date: `${december}-01` }],
      Task: [],
      TimeLog: [],
      Expense: [
        { id: "x1", project_id: "p1", amount: 1000 },
        { id: "x2", project_id: "p1", amount: 100, currency: "USD", exchange_rate: 83, base_amount: 8300, base_currency: "INR" },
        { id: "x3", project_id: "p1", amount: 50, currency: "USD" },
      ],
    };
    renderPage(Projects);
    const row = (await screen.findByText("Expenses")).closest("div");
    // ₹1,000 + ₹8,300; the $50 without a rate is left out, not added as ₹50.
    expect(row).toHaveTextContent("9,300");
    expect(screen.getByText("1 expense in USD is not included: add an exchange rate.")).toBeInTheDocument();
    expect(await screen.findByText("Net Profit")).toBeInTheDocument();
    expect(screen.getByText("Net Profit").closest("div")).toHaveTextContent("40,700");
  });
});
