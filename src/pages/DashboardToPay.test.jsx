import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin" } }));
const ok = (value) => () => Promise.resolve(value);

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => ({ status: "ok" }) }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({ list: () => (mocks.lists[name] || ok([]))() });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({ staffInvitationService: { list: () => Promise.resolve([]) } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/hooks/useLookups", () => ({ useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }) }));

import Dashboard from "./Dashboard";
import { addDaysISO, todayISO } from "@/lib/format";

const rent = () => ({ id: "r1", name: "Rent", category: "rent", amount: 30000, currency: "INR", amount_type: "fixed", repeat: "yearly", first_due_date: addDaysISO(todayISO(), -2), tracking_from: addDaysISO(todayISO(), -5), status: "active", pauses: [], skipped_periods: [] });

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.lists = { RecurringExpense: ok([rent()]), PayrollPerson: ok([{ id: "p1", full_name: "Ravi", monthly_salary: 25000, currency: "INR", active: true }]) };
});

describe("Dashboard: To pay this month", () => {
  it("admins see bills and salaries still to pay, linking to Recurring expenses", async () => {
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const card = (await screen.findByText("To pay this month", {}, { timeout: 5000 })).closest("a");
    expect(card).toHaveAttribute("href", "/recurring-expenses?tab=this-month");
    expect(await screen.findByText("Bills and salaries not paid yet", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(card).toHaveTextContent("55,000");
  });

  it("staff never see it", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await screen.findByRole("region", { name: "My summary" });
    expect(screen.queryByText("To pay this month")).toBeNull();
  });
});
