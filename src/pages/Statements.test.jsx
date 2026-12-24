import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, user: { id: "admin-1", role: "admin" } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({ list: async () => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value) });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { default_currency: "INR", workspace_name: "Pumpkin" }, isModuleEnabled: () => true }) }));
vi.mock("@/lib/privateSettingsService", () => ({ privateSettingsService: { load: async () => ({ available: true, bank: null }) } }));
vi.mock("@/hooks/useLookups", () => {
  const clients = [{ id: "c1", company_name: "Dubai Gold", contact_person: "Aisha" }];
  return { useLookups: () => ({ clients, clientMap: { c1: clients[0] }, users: [], projects: [], loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Statements from "./Statements";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";

const inv = (id, extra) => ({ id, invoice_number: `INV/2026-27/000${id}`, client_id: "c1", status: "sent", issue_date: "2026-11-01", due_date: "2026-11-15", subtotal: 1000, total_amount: 1000, balance_due: 1000, advance_paid: 0, ...extra });
const renderAt = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/" element={<p>Home page</p>} />
      <Route path="/statements" element={<AdminRoute><Statements /></AdminRoute>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.store = {
    "Invoice:1": inv("1", { currency: "INR" }),
    "Invoice:2": inv("2", { currency: "AED", total_amount: 500, balance_due: 500 }),
    "Invoice:3": inv("3", { currency: "INR", status: "draft" }),
    "Income:p1": { id: "p1", invoice_id: "1", amount: 400, tds_amount: 100, date_received: "2026-11-20" },
  };
});

describe("statements page", () => {
  it("shows one statement per currency, with payments, TDS, ageing and a WhatsApp message", async () => {
    renderAt("/statements?client=c1&from=2026-10-01&to=2026-12-31");
    const inr = await screen.findByRole("region", { name: "Statement in INR" });
    const aed = screen.getByRole("region", { name: "Statement in AED" });
    expect(within(inr).getByText("Closing balance", { selector: "dt" }).nextSibling).toHaveTextContent("₹500.00");
    expect(within(inr).getByText("TDS", { selector: "dt" }).nextSibling).toHaveTextContent("₹100.00");
    expect(within(inr).getByText("31–60 days overdue").nextSibling).toHaveTextContent("₹500.00");
    expect(within(aed).getByText("Closing balance", { selector: "dt" }).nextSibling).toHaveTextContent("500.00");
    // The draft is left out.
    expect(screen.queryByText(/INV\/2026-27\/0003/)).not.toBeInTheDocument();
    expect(within(inr).getByLabelText("WhatsApp message").value).toContain("Hi Aisha,");
    expect(within(inr).getByRole("button", { name: "Copy WhatsApp message" })).toBeInTheDocument();
    expect(within(inr).getByRole("button", { name: "Download PDF" })).toBeInTheDocument();
  });

  it("asks for a client first", async () => {
    renderAt("/statements");
    expect(await screen.findByText("Choose a client to see their statement.")).toBeInTheDocument();
  });

  it("staff are sent away", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderAt("/statements");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});
