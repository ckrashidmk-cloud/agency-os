import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  settings: { default_currency: "INR", invoice_prefix: "INV", proforma_prefix: "PI", gstin: "32ABCDE1234F1Z5", workspace_name: "Pumpkin" },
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
    filter: async (conditions) => ({
      items: Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value)
        .filter((record) => Object.entries(conditions).every(([key, value]) => record[key] === value)),
    }),
    create: async (data) => {
      const record = { id: `${name.toLowerCase()}-${mocks.creates.length + 1}`, ...data };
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
vi.mock("@/lib/privateSettingsService", () => ({ privateSettingsService: { load: async () => ({ available: true, bank: null }) } }));
vi.mock("@/hooks/useLookups", () => {
  const clients = [
    { id: "c-in", company_name: "Kochi Foods", billing_address: "MG Road, Kochi", tax_id: "32AAAAA0000A1Z5" },
    { id: "c-ae", company_name: "Dubai Gold", currency: "AED" },
  ];
  return { useLookups: () => ({ clients, clientMap: Object.fromEntries(clients.map((c) => [c.id, c])), users: [], projects: [], userMap: {}, projectMap: {}, loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/clients/ClientDialog", () => ({ default: () => null }));

import InvoiceEditor from "./InvoiceEditor";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<p>Home page</p>} />
        <Route path="/invoices" element={<p>Invoice list</p>} />
        <Route path="/invoices/:id" element={<AdminRoute><InvoiceEditor /></AdminRoute>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

/** Open a page and wait until the invoice form has loaded. */
async function openPage(path) {
  const view = renderAt(path);
  await screen.findAllByLabelText("Description");
  return view;
}

const preview = () => within(screen.getByRole("region", { name: "Invoice preview" }));
const lastInvoiceWrite = () => [...mocks.creates.map(([name, record]) => [name, record]), ...mocks.updates.map(([name, id, patch]) => [name, { id, ...patch }])]
  .filter(([name]) => name === "Invoice").pop()?.[1];
const confirmWith = async (user, label) => user.click(await screen.findByRole("button", { name: label }));

async function fillOneItem(user, { description = "Logo design", rate = "10000" } = {}) {
  const description1 = screen.getByLabelText("Description");
  await user.clear(description1);
  await user.type(description1, description);
  const rate1 = screen.getByLabelText("Rate");
  await user.clear(rate1);
  await user.type(rate1, rate);
}

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.settings = { default_currency: "INR", invoice_prefix: "INV", proforma_prefix: "PI", gstin: "32ABCDE1234F1Z5", workspace_name: "Pumpkin" };
  mocks.store = {};
  mocks.creates = [];
  mocks.updates = [];
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: "INV/2026-27/0001", error: null });
});

describe("new invoice page", () => {
  it("starts from a purpose with rates of 0, and the preview shows a draft INVOICE", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await user.click(screen.getByRole("button", { name: "Monthly social media" }));
    const descriptions = screen.getAllByLabelText("Description");
    expect(descriptions.map((field) => field.value)).toEqual(["Social media management", "Post designs", "Reels editing"]);
    screen.getAllByLabelText("Rate").forEach((field) => expect(field).toHaveValue(0));
    expect(preview().getByText("INVOICE")).toBeInTheDocument();
    expect(preview().getByText("Draft")).toBeInTheDocument();
    expect(preview().getByText("DRAFT")).toBeInTheDocument();
  }, 20000);

  it("asks before replacing items already typed", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "Website" }));
    expect(await screen.findByText(/already typed will be replaced/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Description")).toHaveValue("Logo design");
    await user.click(screen.getByRole("button", { name: "Website" }));
    await confirmWith(user, "Replace items");
    expect(screen.getAllByLabelText("Description")[0]).toHaveValue("Website design and development");
  }, 20000);

  it("saves a draft without a client, with no number", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await fillOneItem(user);
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.creates).toHaveLength(1));
    expect(lastInvoiceWrite()).toMatchObject({ status: "draft", invoice_number: "", client_id: null, total_amount: 10000, balance_due: 10000, currency: "INR" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  }, 20000);

  it("needs a client to mark it as sent", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a client before marking it as sent");
    expect(mocks.creates).toHaveLength(0);
  }, 20000);

  it("numbers it when it is marked as sent, keeps the client's details, and locks it", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    await waitFor(() => expect(lastInvoiceWrite()?.status).toBe("sent"));
    expect(mocks.rpc).toHaveBeenCalledWith("next_invoice_number", { series: "invoice", prefix: "INV", issue_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(lastInvoiceWrite()).toMatchObject({
      invoice_number: "INV/2026-27/0001",
      client_id: "c-in",
      client_snapshot: { name: "Kochi Foods", address: "MG Road, Kochi", tax_id: "32AAAAA0000A1Z5" },
    });
    expect(await screen.findByText(/its number, client, items and tax are locked/)).toBeInTheDocument();
    expect(screen.getByLabelText("Description")).toBeDisabled();
    expect(screen.getByRole("link", { name: "Create revised copy" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel invoice" })).toBeInTheDocument();
  }, 20000);

  it("before the numbering migration runs, keeps the work as a draft and says what to run", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    expect(await screen.findByText(/20270106000000_invoice_numbers\.sql/)).toBeInTheDocument();
    await waitFor(() => expect(lastInvoiceWrite()).toMatchObject({ status: "draft", invoice_number: "" }));
  }, 20000);

  it("with tax on, the title is TAX INVOICE and the rate must be typed", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    await fillOneItem(user);
    await user.click(screen.getByRole("switch", { name: "Charge tax" }));
    expect(preview().getByText("TAX INVOICE")).toBeInTheDocument();
    await choose(user, "Tax", "CGST + SGST (same state)");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the tax rate");
    await user.type(screen.getByLabelText("Tax rate (%)"), "18");
    await user.type(screen.getByLabelText("Place of supply"), "Kerala (32)");
    expect(preview().getByText("CGST @ 9%")).toBeInTheDocument();
    expect(preview().getByText("₹11,800.00")).toBeInTheDocument();
  }, 20000);

  it("an AED invoice needs its exchange rate to be sent, but a draft saves without one", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Dubai Gold");
    await fillOneItem(user, { rate: "1000" });
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This invoice is in AED. Enter the exchange rate to INR first.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastInvoiceWrite()).toMatchObject({ status: "draft", currency: "AED", exchange_rate: null }));
  }, 20000);

  it("saves a template without the client, number or dates", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "Save as template" }));
    await user.type(await screen.findByLabelText("Template name"), "Logo package");
    await user.click(screen.getByRole("button", { name: "Save template" }));
    await waitFor(() => expect(mocks.creates).toHaveLength(1));
    const [, template] = mocks.creates[0];
    expect(template).toMatchObject({ is_template: true, template_name: "Logo package", items: [expect.objectContaining({ description: "Logo design", rate: 10000 })] });
    for (const key of ["client_id", "invoice_number", "issue_date", "due_date"]) expect(template).not.toHaveProperty(key);
  }, 20000);
});

describe("sent invoices", () => {
  const sent = {
    id: "i1", invoice_number: "INV/2026-27/0004", status: "sent", client_id: "c-in", issue_date: "2026-12-01", sent_date: "2026-12-01", currency: "INR",
    items: [{ description: "Logo", unit: "", hsn_sac: "", quantity: 1, rate: 8000, amount: 8000 }],
    subtotal: 8000, discount_amount: 0, taxable_amount: 8000, taxes: [], tax_amount: 0, total_amount: 8000, advance_paid: 0, balance_due: 8000,
  };

  it("a revised copy, once sent, cancels the original with the reason", async () => {
    mocks.store["Invoice:i1"] = sent;
    mocks.rpc.mockResolvedValue({ data: "INV/2026-27/0005", error: null });
    const user = userEvent.setup();
    renderAt("/invoices/new?copy=i1&mode=revise");
    expect(await screen.findByText(/This revises another invoice/)).toBeInTheDocument();
    expect(screen.getByLabelText("Description")).toHaveValue("Logo");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    await waitFor(() => expect(mocks.updates.find(([, id]) => id === "i1")).toBeTruthy());
    const [, , patch] = mocks.updates.find(([, id]) => id === "i1");
    expect(patch).toMatchObject({ status: "cancelled", cancel_reason: "Replaced by INV/2026-27/0005" });
    expect(mocks.creates[0][1]).toMatchObject({ invoice_number: "INV/2026-27/0005", revises_invoice_id: "i1" });
  }, 20000);

  it("can be cancelled with a reason", async () => {
    mocks.store["Invoice:i1"] = sent;
    const user = userEvent.setup();
    renderAt("/invoices/i1");
    await user.click(await screen.findByRole("button", { name: "Cancel invoice" }));
    await user.type(await screen.findByLabelText("Reason for cancelling"), "Client changed the scope");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel invoice" }));
    await waitFor(() => expect(mocks.updates.at(-1)).toEqual(["Invoice", "i1", expect.objectContaining({ status: "cancelled", cancel_reason: "Client changed the scope" })]));
  }, 20000);

  it("an older invoice opens with the same total, its number kept", async () => {
    mocks.store["Invoice:old"] = { id: "old", invoice_number: "INV-482913", status: "sent", client_id: "c-in", issue_date: "2026-06-01", items: [{ description: "Design", quantity: 1, rate: 1500, amount: 1500 }], total_amount: 1500 };
    renderAt("/invoices/old");
    expect(await screen.findByRole("heading", { name: "INV-482913" })).toBeInTheDocument();
    expect(preview().getAllByText("₹1,500.00").length).toBeGreaterThan(0);
    expect(preview().getByText("Invoice no.:")).toBeInTheDocument();
    expect(preview().queryByText("DRAFT")).not.toBeInTheDocument();
  }, 20000);
});

describe("access", () => {
  it("sends staff away", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderAt("/invoices/new");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});
