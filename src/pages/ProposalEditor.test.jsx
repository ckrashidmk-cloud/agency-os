import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  settings: { default_currency: "INR", proposal_default_terms: "50% advance. Balance before final files." },
  rpc: vi.fn(),
  store: {},
  creates: [],
  updates: [],
}));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...args) => mocks.rpc(...args) }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    list: async () => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value),
    create: async (data) => {
      const record = { id: data.id || `${name.toLowerCase()}-${mocks.creates.length + 1}`, ...data };
      if (mocks.store[`${name}:${record.id}`]) throw Object.assign(new Error("duplicate key"), { code: "23505" });
      // Like the unique index on proposal numbers.
      if (name === "Proposal" && record.proposal_number
        && Object.values(mocks.store).some((other) => other.proposal_number === record.proposal_number)) {
        throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
      }
      mocks.store[`${name}:${record.id}`] = record;
      mocks.creates.push([name, record]);
      return record;
    },
    update: async (id, patch) => {
      const record = { ...(mocks.store[`${name}:${id}`] || { id }), ...patch, id };
      mocks.store[`${name}:${id}`] = record;
      mocks.updates.push([name, id, patch]);
      return record;
    },
    delete: async (id) => { delete mocks.store[`${name}:${id}`]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, isLoadingAuth: false }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: mocks.settings, isModuleEnabled: () => true }) }));
vi.mock("@/hooks/useLookups", () => {
  const clients = [{ id: "c-in", company_name: "Kochi Foods" }, { id: "c-ae", company_name: "Dubai Gold", currency: "AED" }];
  return { useLookups: () => ({ clients, clientMap: Object.fromEntries(clients.map((c) => [c.id, c])), users: [], projects: [], userMap: {}, projectMap: {}, loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import ProposalEditor from "./ProposalEditor";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";
import { localDateString } from "@/lib/income";
import { addDays } from "@/lib/proposals";

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<p>Home page</p>} />
        <Route path="/proposals/:id" element={<AdminRoute><ProposalEditor /></AdminRoute>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

const lastSave = () => [...mocks.creates, ...mocks.updates.map(([name, id, patch]) => [name, { id, ...patch }])].filter(([name]) => name === "Proposal").pop()?.[1];

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.store = {};
  mocks.creates = [];
  mocks.updates = [];
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: "PRO-2026-001", error: null });
});

describe("new proposal", () => {
  it("defaults the dates and terms, uses the client's currency, keeps tax off, and numbers it on save", async () => {
    const user = userEvent.setup();
    renderAt("/proposals/new");
    const today = localDateString();
    expect(screen.getByLabelText("Issue date")).toHaveValue(today);
    expect(screen.getByLabelText("Valid until")).toHaveValue(addDays(today, 15));
    expect(screen.getByLabelText("Terms")).toHaveValue("50% advance. Balance before final files.");
    expect(screen.getByLabelText("Tax %")).toBeDisabled();

    await user.type(screen.getByLabelText("Title *"), "2027 desk calendar");
    await choose(user, "Client", "Dubai Gold");
    expect(screen.getByText("Rate (AED)")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Item 1 description"), "Calendar design");
    await user.clear(screen.getByLabelText("Item 1 rate"));
    await user.type(screen.getByLabelText("Item 1 rate"), "10000");
    await user.type(screen.getByLabelText("Discount % (optional)"), "10");
    expect(screen.getByTestId("proposal-total")).toHaveTextContent(/AED\s?9,000\.00/);
    await user.click(screen.getByRole("switch", { name: "Add tax" }));
    await user.type(screen.getByLabelText("Tax %"), "5");
    expect(screen.getByTestId("proposal-total")).toHaveTextContent(/AED\s?9,450\.00/);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastSave()).toBeTruthy());
    expect(mocks.rpc).toHaveBeenCalledWith("next_proposal_number");
    expect(lastSave()).toMatchObject({
      proposal_number: "PRO-2026-001", title: "2027 desk calendar", client_id: "c-ae", currency: "AED", status: "draft",
      subtotal: 10000, discount_amount: 1000, tax_amount: 450, total: 9450, value: 9450, tax_enabled: true,
      items: [{ description: "Calendar design", quantity: 1, rate: 10000, amount: 10000 }],
    });
    expect(await screen.findByRole("heading", { name: "PRO-2026-001" })).toBeInTheDocument();
  // Types a whole proposal; it takes about 11s alone and can pass 15s when the full suite runs.
  }, 30000);

  it("saves a draft without a number before the numbering migration is run, and says so", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    const user = userEvent.setup();
    renderAt("/proposals/new");
    await user.type(screen.getByLabelText("Title *"), "Logo refresh");
    await choose(user, "Client", "Kochi Foods");
    await user.type(screen.getByLabelText("Item 1 description"), "Logo");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/saved without a number/)).toBeInTheDocument();
    expect(lastSave()).toMatchObject({ proposal_number: null, currency: "INR" });
  });

  it("takes the next number if another proposal took it at the same moment", async () => {
    mocks.store["Proposal:taken"] = { id: "taken", proposal_number: "PRO-2026-001" };
    mocks.rpc.mockResolvedValueOnce({ data: "PRO-2026-001", error: null }).mockResolvedValueOnce({ data: "PRO-2026-002", error: null });
    const user = userEvent.setup();
    renderAt("/proposals/new");
    await user.type(screen.getByLabelText("Title *"), "Retainer");
    await choose(user, "Client", "Kochi Foods");
    await user.type(screen.getByLabelText("Item 1 description"), "Monthly");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastSave()).toBeTruthy());
    expect(lastSave().proposal_number).toBe("PRO-2026-002");
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("asks for a client and descriptions before saving", async () => {
    const user = userEvent.setup();
    renderAt("/proposals/new");
    await user.type(screen.getByLabelText("Title *"), "No client");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a client.");
    expect(lastSave()).toBeUndefined();
  });
});

describe("existing proposals", () => {
  it("an older proposal opens with its value and keeps it, without being given a currency", async () => {
    mocks.store["Proposal:old"] = { id: "old", title: "Q4 retainer", client_id: "c-ae", status: "draft", amount: 45000, notes: "Old scope", created_date: "2026-03-02T10:00:00Z" };
    const user = userEvent.setup();
    renderAt("/proposals/old");
    expect(await screen.findByTestId("proposal-total")).toHaveTextContent("₹45,000.00");
    expect(screen.getByLabelText("Scope")).toHaveValue("Old scope");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastSave()).toBeTruthy());
    expect(lastSave()).toMatchObject({ value: 45000, total: 45000, proposal_number: "PRO-2026-001" });
    expect(lastSave()).not.toHaveProperty("currency");
  });

  it("Mark as sent stores the date", async () => {
    mocks.store["Proposal:p1"] = { id: "p1", proposal_number: "PRO-2026-003", title: "Site", client_id: "c-in", status: "draft", items: [{ description: "Build", quantity: 1, rate: 1000 }], total: 1000, valid_until: addDays(localDateString(), 10) };
    const user = userEvent.setup();
    renderAt("/proposals/p1");
    await user.click(await screen.findByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(lastSave()?.status).toBe("sent"));
    expect(lastSave().sent_date).toBe(localDateString());
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("warns when valid until is in the past, and can extend it", async () => {
    mocks.store["Proposal:p2"] = { id: "p2", proposal_number: "PRO-2026-004", title: "Old offer", client_id: "c-in", status: "sent", items: [{ description: "Work", quantity: 1, rate: 500 }], total: 500, valid_until: "2026-01-01" };
    const user = userEvent.setup();
    renderAt("/proposals/p2");
    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent(/This proposal expired on/);
    expect(screen.getByRole("button", { name: "Mark as sent" })).toBeDisabled();
    await user.click(within(warning).getByRole("button", { name: "Extend by 15 days" }));
    expect(screen.getByLabelText("Valid until")).toHaveValue(addDays(localDateString(), 15));
    expect(screen.queryByText(/This proposal expired on/)).not.toBeInTheDocument();
  });

  it("converts once into a project and offers a draft advance invoice", async () => {
    mocks.store["Proposal:p3"] = {
      id: "p3", proposal_number: "PRO-2026-005", title: "Calendar", client_id: "c-ae", currency: "AED", status: "approved",
      items: [{ description: "Design", quantity: 1, rate: 12000 }], total: 12000, advance_percent: 50, scope: "14 pages", valid_until: addDays(localDateString(), 5),
    };
    const user = userEvent.setup();
    renderAt("/proposals/p3");
    await user.click(await screen.findByRole("button", { name: "Convert to project" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Convert to project" }));
    const offer = await screen.findByRole("alertdialog", { name: "Create a draft advance invoice?" });
    expect(offer).toHaveTextContent(/AED\s?6,000\.00/);
    await user.click(within(offer).getByRole("button", { name: "Create draft invoice" }));
    await waitFor(() => expect(mocks.creates.filter(([name]) => name === "Invoice")).toHaveLength(1));
    const projects = mocks.creates.filter(([name]) => name === "Project");
    expect(projects).toHaveLength(1);
    expect(projects[0][1]).toMatchObject({ id: "proposal-p3-project", budget: 12000, currency: "AED", description: "14 pages" });
    expect(mocks.creates.find(([name]) => name === "Invoice")[1]).toMatchObject({ status: "draft", total_amount: 6000, currency: "AED" });
    expect(await screen.findByText(/Converted to a project/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Convert to project" })).not.toBeInTheDocument();
  });

  it("saves a template without its client, number or dates", async () => {
    mocks.store["Proposal:p4"] = { id: "p4", proposal_number: "PRO-2026-006", title: "Calendar package", client_id: "c-in", status: "draft", items: [{ description: "Design", quantity: 1, rate: 8000 }], total: 8000, terms: "Net 15", valid_until: addDays(localDateString(), 5) };
    const user = userEvent.setup();
    renderAt("/proposals/p4");
    await user.click(await screen.findByRole("button", { name: "Save as template" }));
    await waitFor(() => expect(mocks.creates).toHaveLength(1));
    const template = mocks.creates[0][1];
    expect(template).toMatchObject({ is_template: true, title: "Calendar package", terms: "Net 15", items: [{ description: "Design", quantity: 1, rate: 8000 }] });
    for (const field of ["client_id", "proposal_number", "issue_date", "valid_until", "follow_up_date", "currency"]) expect(template).not.toHaveProperty(field);
  });

  it("staff are sent away from proposals", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    mocks.store["Proposal:p5"] = { id: "p5", title: "Secret", client_id: "c-in", status: "draft", total: 100 };
    renderAt("/proposals/p5");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
    expect(screen.queryByText("Secret")).not.toBeInTheDocument();
  });
});

describe("proposal from a lead", () => {
  it("uses the lead's details and currency, saves without a client, and moves the lead to Proposal sent when sent", async () => {
    mocks.store["Lead:L1"] = { id: "L1", name: "Ravi", company: "Ravi Traders", email: "ravi@traders.ae", service: "Website", stage: "meeting", owner_id: "admin-1" };
    mocks.store["LeadValue:L1"] = { id: "L1", lead_id: "L1", amount: 8000, currency: "AED" };
    const user = userEvent.setup();
    renderAt("/proposals/new?lead=L1");
    expect(await screen.findByLabelText("Title *")).toHaveValue("Website for Ravi Traders");
    expect(screen.getByRole("link", { name: "Ravi Traders" })).toHaveAttribute("href", "/leads?lead=L1");
    expect(screen.queryByRole("combobox", { name: "Client" })).not.toBeInTheDocument();
    expect(screen.getByText("Rate (AED)")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Item 1 description"), "Five-page website");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(mocks.store["Lead:L1"].stage).toBe("proposal_sent"));
    expect(Object.values(mocks.store).find((record) => record.proposal_number)).toMatchObject({ lead_id: "L1", client_id: null, currency: "AED", status: "sent" });
  });
});
