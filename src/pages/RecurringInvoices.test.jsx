import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, creates: [], updates: [], check: { status: "ok" }, user: { id: "admin-1", role: "admin" } }));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/dataClient", () => {
  const all = (name) => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value);
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    list: async () => all(name),
    filter: async (conditions) => ({ items: all(name).filter((record) => Object.entries(conditions).every(([key, value]) => record[key] === value)) }),
    create: async (data) => {
      const record = { id: data.id || `${name}-${mocks.creates.length + 1}`, ...data };
      if (mocks.store[`${name}:${record.id}`]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[`${name}:${record.id}`] = record;
      mocks.creates.push([name, record]);
      return record;
    },
    update: async (id, patch) => {
      mocks.store[`${name}:${id}`] = { ...mocks.store[`${name}:${id}`], ...patch, id };
      mocks.updates.push([name, id, patch]);
      return mocks.store[`${name}:${id}`];
    },
    delete: async (id) => { delete mocks.store[`${name}:${id}`]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { default_currency: "INR" }, isModuleEnabled: () => true }) }));
vi.mock("@/hooks/useLookups", () => {
  const clients = [{ id: "c1", company_name: "Kochi Foods" }];
  return { useLookups: () => ({ clients, clientMap: { c1: clients[0] }, users: [], projects: [], userMap: {}, projectMap: {}, loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import RecurringInvoices from "./RecurringInvoices";
import RecurringInvoiceEditor from "./RecurringInvoiceEditor";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";
import { todayISO, addDaysISO } from "@/lib/format";

const renderAt = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/" element={<p>Home page</p>} />
      <Route path="/recurring-invoices" element={<AdminRoute><RecurringInvoices /></AdminRoute>} />
      <Route path="/recurring-invoices/:id" element={<AdminRoute><RecurringInvoiceEditor /></AdminRoute>} />
    </Routes>
  </MemoryRouter>,
);
const drafts = () => mocks.creates.filter(([name]) => name === "Invoice").map(([, record]) => record);
const monthsAgo = (n) => {
  const [y, m] = todayISO().split("-").map(Number);
  const index = y * 12 + (m - 1) - n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
};
const schedule = (extra = {}) => ({
  id: "r1", name: "Monthly social media", client_id: "c1", currency: "INR", status: "active",
  items: [{ description: "Social media", quantity: 1, rate: 20000 }], due_days: 7,
  start_date: monthsAgo(6), repeat: "monthly", day_of_month: 1, end_date: "", last_period: "", ...extra,
});

// A fixed "today" (mid-month, in Asia/Kolkata), so no result depends on the real date:
// on the 31st, "day 31" would be today and a schedule starting today would already be due.
// Only Date is faked; timers stay real, so typing and waiting work as usual.
const TEST_NOW = new Date("2026-12-15T10:00:00+05:30");

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TEST_NOW);
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.creates = [];
  mocks.updates = [];
  mocks.check = { status: "ok" };
  mocks.user = { id: "admin-1", role: "admin" };
});

describe("recurring invoices page", () => {
  it("before the database update, says which migration to run and saves nothing", async () => {
    mocks.check = { status: "missing", migrations: ["20270109000000_recurring_and_service_rates.sql"] };
    renderAt("/recurring-invoices");
    expect(await screen.findByText("Database update needed")).toBeInTheDocument();
    expect(screen.getByText("20270109000000_recurring_and_service_rates.sql")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /New recurring invoice/ })).not.toBeInTheDocument();
  });

  it("opening the page makes the one due draft, never sent, and shows it is ready", async () => {
    mocks.store["RecurringInvoice:r1"] = schedule({ last_period: monthsAgo(1) });
    renderAt("/recurring-invoices");
    expect(await screen.findByText("1 recurring draft ready to check")).toBeInTheDocument();
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ status: "draft", issue_date: monthsAgo(0), recurring_id: "r1", total_amount: 20000 });
    expect(drafts()[0].invoice_number).toBeUndefined();
  });

  it("missed periods are listed; only the ticked ones are made and the rest skipped", async () => {
    const user = userEvent.setup();
    mocks.store["RecurringInvoice:r1"] = schedule({ last_period: monthsAgo(4) });
    renderAt("/recurring-invoices");
    const section = await screen.findByRole("region", { name: "Periods to choose" });
    expect(drafts()).toHaveLength(0);
    const boxes = within(section).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    await user.click(boxes[3]);
    await user.click(within(section).getByRole("button", { name: "Make 1 draft, skip the rest" }));
    await user.click(await screen.findByRole("button", { name: "Make 1 draft" }));
    await waitFor(() => expect(drafts()).toHaveLength(1));
    expect(drafts()[0].issue_date).toBe(monthsAgo(0));
    expect(mocks.store["RecurringInvoice:r1"]).toMatchObject({ last_period: monthsAgo(0), needs_review: false });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Periods to choose" })).not.toBeInTheDocument());
  }, 20000);

  it("pause stops drafts; resume lists the paused periods instead of making them", async () => {
    const user = userEvent.setup();
    mocks.store["RecurringInvoice:r1"] = schedule({ last_period: monthsAgo(0) });
    renderAt("/recurring-invoices");
    await user.click(await screen.findByRole("button", { name: "More actions for Monthly social media" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
    await waitFor(() => expect(mocks.store["RecurringInvoice:r1"].status).toBe("paused"));
    // A month later, while paused: nothing is made.
    mocks.store["RecurringInvoice:r1"].last_period = monthsAgo(1);
    await user.click(await screen.findByRole("button", { name: "More actions for Monthly social media" }));
    await user.click(await screen.findByRole("menuitem", { name: "Resume" }));
    expect(await screen.findByRole("region", { name: "Periods to choose" })).toBeInTheDocument();
    expect(drafts()).toHaveLength(0);
  }, 20000);

  it("skip next asks first, then passes over that period", async () => {
    const user = userEvent.setup();
    mocks.store["RecurringInvoice:r1"] = schedule({ last_period: monthsAgo(0) });
    renderAt("/recurring-invoices");
    await user.click(await screen.findByRole("button", { name: "More actions for Monthly social media" }));
    await user.click(await screen.findByRole("menuitem", { name: "Skip next" }));
    await user.click(await screen.findByRole("button", { name: "Skip it" }));
    await waitFor(() => expect(mocks.store["RecurringInvoice:r1"].last_period).toBe(addDaysISO(monthsAgo(-1), 0)));
  });

  it("staff are sent away", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderAt("/recurring-invoices");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});

describe("recurring invoice editor", () => {
  it("needs a client and a total, then saves an active schedule", async () => {
    const user = userEvent.setup();
    renderAt("/recurring-invoices/new");
    await user.type(await screen.findByLabelText("Name *"), "Retainer");
    await user.click(screen.getByRole("button", { name: "Save recurring invoice" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the client.");
    await user.click(screen.getByRole("combobox", { name: "Client" }));
    await user.click(await screen.findByRole("option", { name: "Kochi Foods" }));
    await user.type(screen.getByLabelText("Description"), "Social media");
    await user.type(screen.getByLabelText("Rate (₹)"), "15000");
    const day = screen.getByLabelText("Day of month");
    await user.clear(day);
    await user.type(day, "31");
    expect(screen.getByText("Months without this day use their last day.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save recurring invoice" }));
    await waitFor(() => expect(mocks.creates.filter(([name]) => name === "RecurringInvoice")).toHaveLength(1));
    expect(mocks.creates[0][1]).toMatchObject({
      name: "Retainer", client_id: "c1", currency: "INR", status: "active", last_period: "", day_of_month: 31, repeat: "monthly", end_date: "",
      items: [{ description: "Social media", quantity: 1, rate: 15000, unit: "", hsn_sac: "" }],
    });
  }, 20000);

  it("a start date in the past asks first, and the due periods are listed, not made", async () => {
    const user = userEvent.setup();
    renderAt("/recurring-invoices/new");
    await user.type(await screen.findByLabelText("Name *"), "Retainer");
    await user.click(screen.getByRole("combobox", { name: "Client" }));
    await user.click(await screen.findByRole("option", { name: "Kochi Foods" }));
    await user.type(screen.getByLabelText("Description"), "Social media");
    await user.type(screen.getByLabelText("Rate (₹)"), "15000");
    const start = screen.getByLabelText("Start date *");
    await user.clear(start);
    await user.type(start, monthsAgo(2));
    const day = screen.getByLabelText("Day of month");
    await user.clear(day);
    await user.type(day, "1");
    await user.click(screen.getByRole("button", { name: "Save recurring invoice" }));
    expect(await screen.findByText("3 periods are already due")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.creates.filter(([name]) => name === "RecurringInvoice")).toHaveLength(1));
    expect(mocks.creates[0][1].needs_review).toBe(true);
    expect(drafts()).toHaveLength(0);
  }, 20000);
});
