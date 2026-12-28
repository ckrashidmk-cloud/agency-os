// Per-record currency on the money pages: each record shows in its own currency,
// totals use base amounts in the workspace currency, and records without a rate
// are left out with a notice.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin" }, loaded: [] }));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => {
      mocks.loaded.push(name);
      const value = mocks.lists[name];
      if (value instanceof Error) throw value;
      return value || [];
    },
    filter: async () => ({ items: mocks.lists[`${name}:filter`] || [] }),
    aggregate: async () => ({ rows: [] }),
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({ staffInvitationService: { list: async () => [], listMembers: async () => [] } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {}, loaded: true }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/income/IncomeDialog", () => ({ default: () => null }));
vi.mock("@/components/expenses/ExpenseDialog", () => ({ default: () => null }));
vi.mock("@/components/projects/ProjectDialog", () => ({ default: () => null }));
vi.mock("@/components/projects/CustomerRequestsPanel", () => ({ default: () => null }));
vi.mock("@/components/targets/TargetDialog", () => ({ default: () => null }));
vi.mock("recharts", () => {
  const Pass = ({ children }) => <div>{children}</div>;
  return { ResponsiveContainer: Pass, BarChart: Pass, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, Legend: () => null, Bar: () => null };
});

import { monthISO } from "@/lib/format";
import Invoices from "./Invoices";
import Financials from "./Financials";
import Dashboard from "./Dashboard";
import Projects from "./Projects";
import Targets from "./Targets";

// The month in the workspace timezone, as the pages count it.
const thisMonth = monthISO();
const day = `${thisMonth}-01`;
const renderPage = (Page, path = "/") => render(<MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>);
const stat = async (label) => (await screen.findAllByText(label))[0].closest("div.rounded-xl");

const INR_PAID = { id: "i-inr", invoice_number: "INV-1", status: "paid", currency: "INR", total_amount: 10000, paid_date: day };
const OLD_PAID = { id: "i-old", invoice_number: "INV-0", status: "paid", total_amount: 5000, paid_date: day }; // no currency
const AED_RATED = { id: "i-aed", invoice_number: "INV-2", status: "paid", currency: "AED", total_amount: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR", paid_date: day };
const AED_NO_RATE = { id: "i-aed-x", invoice_number: "INV-3", status: "sent", currency: "AED", total_amount: 2000 };
const AED_NO_RATE_2 = { ...AED_NO_RATE, id: "i-aed-y", invoice_number: "INV-4" };

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.lists = {};
  mocks.loaded = [];
});

describe("Invoices", () => {
  it("INR only and older records: totals as before, no notice", async () => {
    mocks.lists = { Invoice: [INR_PAID, OLD_PAID] };
    renderPage(Invoices);
    expect(await within(await stat("Collected")).findByText("₹15,000.00")).toBeInTheDocument();
    expect(screen.queryByText(/not included/)).not.toBeInTheDocument();
  });

  it("shows each invoice in its own currency, adds rated ones by base, leaves out unrated ones", async () => {
    mocks.lists = { Invoice: [INR_PAID, AED_RATED, AED_NO_RATE, AED_NO_RATE_2] };
    renderPage(Invoices);
    expect(await within(await stat("Collected")).findByText("₹32,700.00")).toBeInTheDocument();
    expect(await within(await stat("Outstanding")).findByText("₹0.00")).toBeInTheDocument();
    expect(screen.getByText("2 invoices in AED are not included: add an exchange rate.")).toBeInTheDocument();
    // Each unrated AED invoice shows its total and its balance.
    expect(screen.getAllByText(/AED\s?2,000\.00/)).toHaveLength(4);
    expect(screen.getAllByText("No exchange rate")).toHaveLength(2);
  });

  it("the notice's link lists only the invoices left out", async () => {
    mocks.lists = { Invoice: [INR_PAID, AED_NO_RATE] };
    renderPage(Invoices, "/invoices?missing_rate=1");
    expect(await screen.findByText("INV-3")).toBeInTheDocument();
    expect(screen.queryByText("INV-1")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all invoices" })).toBeInTheDocument();
  });
});

describe("Financials", () => {
  it("Make recurring in an expense's row menu opens Recurring expenses with its details; never for Payroll", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    mocks.lists = {
      Expense: [
        { id: "e1", description: "Hosting", category: "software", amount: 2500, date_incurred: day, status: "paid" },
        { id: "e2", description: "Salary", category: "payroll", amount: 40000, date_incurred: day, status: "paid", payslip_id: "payslip-x" },
      ],
    };
    renderPage(Financials);
    await user.click(await screen.findByRole("button", { name: "More actions for Hosting" }));
    expect(await screen.findByRole("menuitem", { name: "Make recurring" })).toHaveAttribute("href", "/recurring-expenses?from_expense=e1");
    expect(screen.queryByRole("button", { name: "More actions for Salary" })).toBeNull();
  });

  it("linked income replaces its invoice, by the amount received", async () => {
    mocks.lists = {
      Invoice: [AED_RATED, INR_PAID],
      Income: [{ id: "in1", invoice_id: "i-aed", source: "invoice_payment", currency: "AED", amount: 1000, base_amount: 22500, exchange_rate: 22.5, base_currency: "INR", date_received: day }],
    };
    renderPage(Financials);
    // 10,000 (INR invoice) + 22,500 (received for the AED invoice), not + 22,700 as well.
    expect(await within(await stat(/^Income ·/)).findByText("₹32,500.00")).toBeInTheDocument();
  });

  it("leaves out income without a rate and says so, with a link", async () => {
    mocks.lists = {
      Invoice: [{ ...AED_NO_RATE, status: "paid", paid_date: day }],
      Income: [{ id: "in2", source: "other", currency: "AED", amount: 300, date_received: day }],
    };
    renderPage(Financials);
    expect(await within(await stat(/^Income ·/)).findByText("₹0.00")).toBeInTheDocument();
    expect(screen.getByText("1 paid invoice in AED is not included: add an exchange rate.")).toBeInTheDocument();
    expect(screen.getByText("1 income entry in AED is not included: add an exchange rate.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add exchange rates" })).toHaveAttribute("href", "/invoices?missing_rate=1");
  });
});

describe("Dashboard", () => {
  it("pending invoices use base amounts and name the ones left out", async () => {
    mocks.lists = { Invoice: [{ ...AED_RATED, status: "sent" }, AED_NO_RATE] };
    renderPage(Dashboard);
    expect(await within(await stat("Pending Invoices")).findByText("₹22,700.00")).toBeInTheDocument();
    expect(screen.getByText("1 invoice in AED is not included: add an exchange rate.")).toBeInTheDocument();
  });

  it("staff never load invoices or see financial totals", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    mocks.lists = { Invoice: [AED_NO_RATE] };
    renderPage(Dashboard);
    await screen.findAllByText(/My/);
    expect(mocks.loaded).not.toContain("Invoice");
    expect(screen.queryByText("Pending Invoices")).not.toBeInTheDocument();
    expect(screen.queryByText(/not included/)).not.toBeInTheDocument();
  });
});

describe("Projects", () => {
  it("profit uses the budget's base amount, and asks for a rate when there is none", async () => {
    mocks.lists = {
      Project: [
        { id: "p1", name: "Dubai launch", status: "active", currency: "AED", budget: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" },
        { id: "p2", name: "Abu Dhabi", status: "active", currency: "AED", budget: 500 },
        { id: "p3", name: "Old site", status: "active", budget: 8000 },
      ],
    };
    renderPage(Projects);
    const rated = (await screen.findByText("Dubai launch")).closest("div.rounded-xl");
    expect(within(rated).getByText(/AED\s?1,000\.00/)).toBeInTheDocument();
    expect(within(rated).getByText("₹22,700.00")).toBeInTheDocument();
    const unrated = screen.getByText("Abu Dhabi").closest("div.rounded-xl");
    expect(within(unrated).getByRole("button", { name: "Add an exchange rate" })).toBeInTheDocument();
    const old = screen.getByText("Old site").closest("div.rounded-xl");
    expect(within(old).getAllByText("₹8,000.00").length).toBeGreaterThan(0);
  });
});

describe("Targets", () => {
  const LINKED_INVOICE = { ...AED_RATED, id: "i-linked", invoice_number: "INV-5" };
  const LISTS = () => ({
    Invoice: [INR_PAID, LINKED_INVOICE, { ...AED_NO_RATE, status: "paid", paid_date: day }],
    Income: [
      { id: "in1", invoice_id: "i-linked", source: "invoice_payment", currency: "AED", amount: 1000, base_amount: 22500, exchange_rate: 22.5, base_currency: "INR", date_received: day },
      { id: "in2", source: "cash", amount: 3000, date_received: day },
      { id: "in3", source: "other", currency: "AED", amount: 50, date_received: day },
    ],
    "IncentiveTarget:filter": [{ id: "t1", target_type: "company", month: thisMonth, target_revenue: 100000 }],
  });

  it("counts the same income as Financials: paid invoices plus logged income, a linked invoice once", async () => {
    mocks.lists = LISTS();
    const targets = renderPage(Targets);
    // 10,000 (INR invoice) + 22,500 (received for the linked AED invoice) + 3,000 (cash).
    const revenue = (await screen.findByText("Company Revenue Target")).closest("div.rounded-xl");
    expect(await within(revenue).findByText("₹35,500.00")).toBeInTheDocument();
    expect(within(revenue).getByText("1 paid invoice in AED is not included: add an exchange rate.")).toBeInTheDocument();
    expect(within(revenue).getByText("1 income entry in AED is not included: add an exchange rate.")).toBeInTheDocument();
    expect(within(revenue).getByRole("link", { name: "Add exchange rates" })).toHaveAttribute("href", "/invoices?missing_rate=1");
    targets.unmount();

    mocks.lists = LISTS();
    renderPage(Financials);
    expect(await within(await stat(/^Income ·/)).findByText("₹35,500.00")).toBeInTheDocument();
  });

  it("says when logged income could not be loaded, instead of quietly showing less", async () => {
    mocks.lists = { ...LISTS(), Income: new Error("network down") };
    renderPage(Targets);
    expect(await screen.findByText(/logged income could not be loaded, so this revenue may be too low/)).toBeInTheDocument();
  });

  it("staff load neither invoices nor income", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    mocks.lists = LISTS();
    renderPage(Targets);
    await screen.findAllByText(/target/i);
    expect(mocks.loaded).not.toContain("Invoice");
    expect(mocks.loaded).not.toContain("Income");
  });
});

// Tax, proformas and templates on the money pages.
describe("tax, proformas and templates", () => {
  const TAXED = {
    id: "i-tax", invoice_number: "INV/2026-27/0001", status: "paid", currency: "INR", paid_date: day,
    items: [{ description: "Social media", quantity: 1, rate: 10000, amount: 10000 }],
    subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [{ label: "IGST", rate: 18, amount: 1800 }],
    tax_amount: 1800, total_amount: 11800, advance_paid: 0, balance_due: 11800, tax_enabled: true, tax_type: "igst", tax_rate: 18,
  };
  const PROFORMA = { ...TAXED, id: "i-pro", invoice_number: "PI/2026-27/0001", invoice_type: "proforma", status: "sent" };
  const TEMPLATE = { id: "tpl", is_template: true, template_name: "Logo package", status: "draft", items: [{ description: "Logo", quantity: 1, rate: 9000 }], total_amount: 9000 };
  const DRAFT = { id: "i-draft", invoice_number: "", status: "draft", currency: "INR", items: [{ description: "Website", quantity: 1, rate: 5000, amount: 5000 }], total_amount: 5000, subtotal: 5000, tax_amount: 0, balance_due: 5000, advance_paid: 0 };

  it("Invoices: templates are not listed or counted, proformas are listed but not counted, drafts show Draft", async () => {
    mocks.lists = { Invoice: [TAXED, PROFORMA, TEMPLATE, DRAFT] };
    renderPage(Invoices);
    expect(await within(await stat("Collected")).findByText("₹11,800.00")).toBeInTheDocument();
    expect(within(await stat("Collected")).getByText("Includes ₹1,800.00 tax")).toBeInTheDocument();
    expect(within(await stat("Outstanding")).getByText("₹0.00")).toBeInTheDocument();
    expect(within(await stat("Draft")).getByText("₹5,000.00")).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByRole("link", { name: "PI/2026-27/0001" })).toBeInTheDocument();
    expect(within(table).getByText("Proforma, not income")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Draft" })).toBeInTheDocument();
    expect(within(table).queryByText("Logo package")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Templates (1)" })).toBeInTheDocument();
  });

  it("Financials: income and profit leave the tax out, and tax collected shows on its own", async () => {
    mocks.lists = { Invoice: [TAXED, PROFORMA, TEMPLATE], Income: [], Expense: [] };
    renderPage(Financials);
    expect(await within(await stat(/^Income ·/)).findByText("₹10,000.00")).toBeInTheDocument();
    expect(within(await stat("Net Profit")).getByText("₹10,000.00")).toBeInTheDocument();
    expect(within(await stat(/^Tax collected ·/)).getByText("₹1,800.00")).toBeInTheDocument();
  });

  it("Targets: company revenue leaves the tax out", async () => {
    mocks.lists = { Invoice: [TAXED, PROFORMA], Income: [], "IncentiveTarget:filter": [{ id: "t1", target_type: "company", month: thisMonth, target_revenue: 100000 }] };
    renderPage(Targets);
    const revenue = (await screen.findByText("Company Revenue Target")).closest("div.rounded-xl");
    expect(await within(revenue).findByText("₹10,000.00")).toBeInTheDocument();
    expect(within(revenue).getByText("Without ₹1,800.00 tax collected")).toBeInTheDocument();
  });
});

// Payments: totals use what was received, and balances.
describe("payments on the money pages", () => {
  const SENT = {
    id: "i-sent", invoice_number: "INV/2026-27/0007", status: "sent", currency: "INR", due_date: "2099-01-31",
    items: [{ description: "Website", quantity: 1, rate: 10000, amount: 10000 }],
    subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [], tax_amount: 0, total_amount: 10000, advance_paid: 0, balance_due: 10000,
  };
  const PART = { id: "pay-a", invoice_id: "i-sent", amount: 4000, date_received: day, payment_type: "advance", method: "upi", currency: "INR" };
  const OLD_SHORT = { id: "i-old2", invoice_number: "INV-9", status: "paid", total_amount: 5000, paid_date: day };
  const OLD_SHORT_PAY = { id: "pay-o", invoice_id: "i-old2", amount: 3000, date_received: day };

  it("Invoices: Collected is what was received, Outstanding the balances; the row shows Received, Balance and Part paid", async () => {
    mocks.lists = { Invoice: [SENT, OLD_PAID], Income: [PART] };
    renderPage(Invoices);
    expect(await within(await stat("Collected")).findByText("₹9,000.00")).toBeInTheDocument(); // 4,000 received + 5,000 older paid invoice
    expect(within(await stat("Outstanding")).getByText("₹6,000.00")).toBeInTheDocument();
    const row = screen.getByRole("link", { name: "INV/2026-27/0007" }).closest("tr");
    expect(within(row).getByText("₹10,000.00")).toBeInTheDocument();
    expect(within(row).getByText("₹4,000.00")).toBeInTheDocument();
    expect(within(row).getByText("₹6,000.00")).toBeInTheDocument();
    expect(within(row).getByText("Part paid")).toBeInTheDocument();
    // Online payment would charge the full total until the new checkout is deployed.
    expect(within(row).queryByRole("button", { name: /^Pay/ })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Record payment: INV/2026-27/0007" })).toBeInTheDocument();
  });

  it("Invoices: an older paid invoice with payments below its total is listed as Check payments, unchanged", async () => {
    mocks.lists = { Invoice: [SENT, OLD_SHORT], Income: [OLD_SHORT_PAY] };
    renderPage(Invoices, "/invoices?filter=check_payments");
    expect(await screen.findByRole("button", { name: "Check payments (1)" })).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByRole("link", { name: "INV-9" })).toBeInTheDocument();
    expect(within(table).queryByRole("link", { name: "INV/2026-27/0007" })).not.toBeInTheDocument();
    expect(within(table).getByText("Check payments")).toBeInTheDocument();
  });

  it("Dashboard: Pending is the balance after payments, not the full total", async () => {
    mocks.lists = { Invoice: [SENT], Income: [PART] };
    renderPage(Dashboard);
    expect(await within(await stat("Pending Invoices")).findByText("₹6,000.00")).toBeInTheDocument();
  });

  it("Financials: a payment counts on its payment date, with TDS shown apart", async () => {
    mocks.lists = { Invoice: [SENT], Income: [{ ...PART, amount: 3600, tds_amount: 400 }], Expense: [] };
    renderPage(Financials);
    const income = await stat(/^Income ·/);
    expect(await within(income).findByText("₹4,000.00")).toBeInTheDocument();
    expect(within(income).getByText("Without tax · includes ₹400.00 TDS deducted")).toBeInTheDocument();
  });
});
