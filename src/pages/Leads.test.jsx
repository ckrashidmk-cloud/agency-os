import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, check: { status: "ok" }, checks: [], failUpdate: null, toast: null, user: { id: "admin-1", role: "admin" } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async (userId) => { mocks.checks.push(userId); return mocks.check; } }));
vi.mock("@/lib/dataClient", () => {
  const key = (name, id) => `${name}:${id}`;
  const rows = (name) => Object.entries(mocks.store).filter(([k]) => k.startsWith(`${name}:`)).map(([, v]) => v);
  const entity = (name) => ({
    list: async () => rows(name),
    filter: async (conditions) => rows(name).filter((row) => Object.entries(conditions).every(([f, x]) => row[f] === x)),
    get: async (id) => mocks.store[key(name, id)] || null,
    create: async (data) => {
      const id = data.id || `${name}-${Object.keys(mocks.store).length + 1}`;
      mocks.store[key(name, id)] = { created_date: "2026-12-25T06:00:00Z", ...data, id };
      return mocks.store[key(name, id)];
    },
    update: async (id, patch) => { if (mocks.failUpdate) throw mocks.failUpdate; mocks.store[key(name, id)] = { ...mocks.store[key(name, id)], ...patch }; return mocks.store[key(name, id)]; },
    delete: async (id) => { delete mocks.store[key(name, id)]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/hooks/useLookups", () => ({ useLookups: () => ({
  users: [{ id: "admin-1", full_name: "Owner", role: "admin" }, { id: "u1", full_name: "Anu", role: "user" }, { id: "u2", full_name: "Bala", role: "user" }],
  userMap: { "admin-1": { full_name: "Owner" }, u1: { full_name: "Anu" }, u2: { full_name: "Bala" } },
  clients: [{ id: "c1", company_name: "Kochi Foods", phone: "9847012345" }], services: [{ id: "s1", name: "Logo design" }], loaded: true,
}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: (...args) => mocks.toast?.(...args) }) }));

import Leads from "./Leads";
import { todayISO } from "@/lib/format";

const renderAt = (path = "/leads") => render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/leads" element={<Leads />} /></Routes></MemoryRouter>);
const today = () => todayISO();

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  window.localStorage.clear();
  mocks.check = { status: "ok" };
  mocks.checks = [];
  mocks.failUpdate = null;
  mocks.toast = vi.fn();
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.store = {
    "Lead:L1": { id: "L1", name: "Ravi", company: "Ravi Traders", phone: "9847012345", stage: "contacted", source: "instagram", owner_id: "u1", helper_ids: ["u2"], next_follow_up: "2026-12-01", created_date: "2026-11-20" },
    "LeadValue:L1": { id: "L1", lead_id: "L1", owner_id: "u1", amount: 40000, currency: "INR" },
  };
});

describe("Leads: the database check", () => {
  it("admin: the check runs; when it cannot run, the page says so", async () => {
    mocks.check = { status: "unknown" };
    renderAt();
    expect(await screen.findByText("The database could not be checked")).toBeInTheDocument();
    expect(mocks.checks).toEqual(["admin-1"]);
  });

  it("staff: the check (admins only) is never called, and the page opens normally", async () => {
    // What staff got before: the check is refused (403), so it "could not be checked".
    mocks.check = { status: "unknown" };
    mocks.user = { id: "u1", role: "user" };
    renderAt();
    expect(await screen.findByLabelText("Leads board")).toBeInTheDocument();
    expect(screen.queryByText("The database could not be checked")).toBeNull();
    expect(mocks.checks).toEqual([]);
  });

  it("staff: a save that fails shows its error", async () => {
    const user = userEvent.setup();
    mocks.user = { id: "u1", role: "user" };
    mocks.failUpdate = new Error("Could not find the table 'public.agency_records'");
    renderAt();
    await user.click(await screen.findByRole("button", { name: "More actions for Ravi" }));
    const items = await screen.findAllByRole("menuitem", { name: /^Move to / });
    await user.click(items.find((item) => !/Lost|Won/.test(item.textContent)));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "The lead could not be moved", description: "Could not find the table 'public.agency_records'", variant: "destructive",
    })));
    expect(mocks.checks).toEqual([]);
  });
});

describe("Leads", () => {
  it("before the migration runs: Database update needed", async () => {
    mocks.check = { status: "missing", migrations: ["20270112000000_leads.sql"] };
    renderAt();
    expect(await screen.findByText("Database update needed")).toBeInTheDocument();
  });

  it("board by stage, with overdue follow-ups at the top and the value for admins", async () => {
    renderAt();
    const board = await screen.findByLabelText("Leads board");
    expect(within(within(board).getByRole("region", { name: "Contacted" })).getByText("Ravi")).toBeInTheDocument();
    expect(within(board).getByText("₹40,000.00")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Follow-ups due" })).toHaveTextContent("1 overdue, 0 today");
  });

  it("the owner sees the value; a helper on the same lead never does", async () => {
    mocks.user = { id: "u1", role: "user" };
    const { unmount } = renderAt();
    expect(await screen.findByText("₹40,000.00")).toBeInTheDocument();
    unmount();
    mocks.user = { id: "u2", role: "user" };
    renderAt();
    expect(await screen.findByText("Ravi")).toBeInTheDocument();
    expect(screen.queryByText(/40,000/)).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Open: Ravi" }));
    expect(await screen.findByRole("dialog")).not.toHaveTextContent(/Expected value|40,000/);
  });

  it("quick add: name, phone, service and follow-up, owned by you", async () => {
    mocks.user = { id: "u2", role: "user" };
    const user = userEvent.setup();
    renderAt();
    await user.click(await screen.findByRole("button", { name: "Quick add" }));
    await user.type(screen.getByLabelText("Name *"), "Meera");
    await user.type(screen.getByLabelText("Phone"), "9000012345");
    await user.type(screen.getByLabelText("Service needed"), "Logo design");
    await user.click(screen.getByRole("button", { name: "Save lead" }));
    await waitFor(() => expect(Object.values(mocks.store).find((record) => record.name === "Meera")).toMatchObject({ owner_id: "u2", phone: "9000012345", service: "Logo design", stage: "new" }));
  });

  it("moving to Lost asks for a reason", async () => {
    const user = userEvent.setup();
    renderAt("/leads");
    await user.click(await screen.findByRole("button", { name: "More actions for Ravi" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move to Lost" }));
    await user.click(await screen.findByRole("button", { name: "Mark as lost" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Give a reason.");
    await user.type(screen.getByLabelText("Reason *"), "Went with another agency");
    await user.click(screen.getByRole("button", { name: "Mark as lost" }));
    await waitFor(() => expect(mocks.store["Lead:L1"]).toMatchObject({ stage: "lost", lost_reason: "Went with another agency" }));
  });

  it("won: admins create the client, warned first that a client has this phone", async () => {
    mocks.store["Lead:L1"].stage = "won";
    mocks.store["Client:c1"] = { id: "c1", company_name: "Kochi Foods", phone: "9847012345" };
    const user = userEvent.setup();
    renderAt("/leads?lead=L1");
    await user.click(await screen.findByRole("button", { name: "Create client" }));
    expect(await screen.findByText("Kochi Foods already has this phone")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Link to that client" }));
    await waitFor(() => expect(mocks.store["Lead:L1"].client_id).toBe("c1"));
  });

  it("staff on a won lead are told an admin adds the client", async () => {
    mocks.store["Lead:L1"].stage = "won";
    mocks.user = { id: "u1", role: "user" };
    renderAt("/leads?lead=L1");
    expect(await screen.findByText("An admin adds the client.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create client" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Create proposal" })).not.toBeInTheDocument();
  });
});
