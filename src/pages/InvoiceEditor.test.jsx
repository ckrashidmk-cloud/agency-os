import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  settings: { default_currency: "INR", invoice_prefix: "INV", proforma_prefix: "PI", gstin: "32ABCDE1234F1Z5", workspace_name: "Pumpkin" },
  rpc: vi.fn(),
  store: {},
  creates: [],
  updates: [],
  deletes: [],
  // (name, data) => an error to throw, as the database would, or null.
  createError: null,
  // (name, id, patch) => an error to throw, or null.
  updateError: null,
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
      const refused = mocks.createError?.(name, data);
      if (refused) throw Object.assign(new Error(refused.message), refused);
      if (data.id && mocks.store[`${name}:${data.id}`]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      const record = { id: `${name.toLowerCase()}-${mocks.creates.length + 1}`, ...data };
      mocks.store[`${name}:${record.id}`] = record;
      mocks.creates.push([name, record]);
      return record;
    },
    update: async (id, patch) => {
      const refused = mocks.updateError?.(name, id, patch);
      if (refused) throw new Error(refused);
      const record = { ...(mocks.store[`${name}:${id}`] || { id }), ...patch, id };
      mocks.store[`${name}:${id}`] = record;
      mocks.updates.push([name, id, patch]);
      return record;
    },
    delete: async (id) => { mocks.deletes.push([name, id]); delete mocks.store[`${name}:${id}`]; },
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
    // As the client form saves an hourly client in the workspace currency.
    { id: "c-hr", company_name: "Hourly Studio", budget_type: "hourly", budget_amount: 150, currency: null },
  ];
  return { useLookups: () => ({ clients, clientMap: Object.fromEntries(clients.map((c) => [c.id, c])), users: [], projects: [], userMap: {}, projectMap: {}, loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/clients/ClientDialog", () => ({ default: () => null }));

import InvoiceEditor from "./InvoiceEditor";
import { AdminRoute } from "@/components/WorkspaceRouteGuard";
import { todayISO } from "@/lib/format";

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
  mocks.deletes = [];
  mocks.createError = null;
  mocks.updateError = null;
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

  it("Duplicate is a new draft dated today: no number, status, payments, advance, dates, recurring period or links", async () => {
    mocks.store["Invoice:i1"] = {
      ...sent, status: "paid", paid_date: "2026-11-20", advance_paid: 2000, recurring_id: "r1", recurring_period: "2026-11",
      revises_invoice_id: "old", from_proforma_id: "pf", replaced_by: "x", cancel_reason: "", template_id: "t1",
      payment_schedule: [{ id: "s1", label: "Advance", percent: 100, due_date: "2026-11-15" }],
    };
    const user = userEvent.setup();
    renderAt("/invoices/new?copy=i1&mode=duplicate");
    expect(await screen.findByLabelText("Description")).toHaveValue("Logo");
    await user.type(screen.getByLabelText("Description"), " v2");
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.creates.some(([name]) => name === "Invoice")).toBe(true));
    const [, copy] = mocks.creates.find(([name]) => name === "Invoice");
    expect(copy).toMatchObject({ status: "draft", issue_date: todayISO() });
    expect(copy.invoice_number || "").toBe("");
    expect(Number(copy.advance_paid) || 0).toBe(0);
    for (const key of ["paid_date", "recurring_id", "recurring_period", "replaced_by", "template_id", "revises_invoice_id", "from_proforma_id"]) expect(copy[key] || "").toBe("");
    expect(copy.payment_schedule.every((part) => !part.due_date)).toBe(true);
    expect(mocks.creates.filter(([name]) => name === "Income")).toEqual([]);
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

describe("payments", () => {
  const sent = {
    id: "i1", invoice_number: "INV/2026-27/0004", status: "sent", client_id: "c-in", issue_date: "2026-12-01", sent_date: "2026-12-01", due_date: "2099-12-31", currency: "INR",
    items: [{ description: "Logo", unit: "", hsn_sac: "", quantity: 1, rate: 8000, amount: 8000 }],
    subtotal: 8000, discount_amount: 0, taxable_amount: 8000, taxes: [], tax_amount: 0, total_amount: 8000, advance_paid: 0, balance_due: 8000,
  };
  const first = { id: "pay-1", invoice_id: "i1", amount: 3000, date_received: "2026-12-05", payment_type: "advance", method: "upi", currency: "INR", receipt_number: "RCT/2026-27/0001" };
  const payments = () => within(screen.getByRole("heading", { name: "Payments" }).parentElement);
  const incomeCreates = () => mocks.creates.filter(([name]) => name === "Income").map(([, record]) => record);
  const rpcByName = () => mocks.rpc.mockImplementation(async (name) => ({ data: name === "next_receipt_number" ? "RCT/2026-27/0002" : "INV/2026-27/0001", error: null }));

  beforeEach(() => {
    mocks.store["Invoice:i1"] = sent;
    mocks.store["Income:pay-1"] = first;
    rpcByName();
  });

  it("shows Total, Received and Balance, and the status is worked out from the payments", async () => {
    await openPage("/invoices/i1");
    expect(payments().getByText("Total").nextSibling).toHaveTextContent("₹8,000.00");
    expect(payments().getByText("Received").nextSibling).toHaveTextContent("₹3,000.00");
    expect(payments().getByText("Balance").nextSibling).toHaveTextContent("₹5,000.00");
    expect(screen.getByText("Part paid")).toBeInTheDocument();
    expect(preview().getByText("Received")).toBeInTheDocument();
    expect(preview().getByText("₹5,000.00")).toBeInTheDocument();
    // An invoice with payments is not revised or cancelled.
    expect(screen.queryByRole("link", { name: "Create revised copy" })).not.toBeInTheDocument();
  }, 20000);

  it("Mark as paid records a final payment for the balance, with date and method; it never just changes the status", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(screen.getByRole("button", { name: "Mark as paid" }));
    const dialog = await screen.findByRole("dialog", { name: "Record final payment" });
    expect(within(dialog).getByLabelText(/Amount received/)).toHaveValue(5000);
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose how it was paid.");
    await choose(user, "Method", "UPI");
    await user.type(within(dialog).getByLabelText("Reference number"), "UTR998");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(incomeCreates()).toHaveLength(1));
    expect(incomeCreates()[0]).toMatchObject({
      invoice_id: "i1", client_id: "c-in", amount: 5000, tds_amount: 0, payment_type: "final", method: "upi", reference: "UTR998",
      date_received: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), receipt_number: "RCT/2026-27/0002", currency: "INR",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("next_receipt_number", expect.objectContaining({ prefix: "RCT" }));
    expect(mocks.updates.filter(([name, , patch]) => name === "Invoice" && patch.status === "paid")).toEqual([]);
    await waitFor(() => expect(payments().getByText("Balance").nextSibling).toHaveTextContent("₹0.00"));
  }, 20000);

  it("blocks a payment above the balance, with a clear message", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record payment" });
    const amount = within(dialog).getByLabelText(/Amount received/);
    await user.clear(amount);
    await user.type(amount, "5000.50");
    await choose(user, "Method", "Cash");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This is ₹0.50 more than the balance of ₹5,000.00. Nothing was saved.");
    expect(incomeCreates()).toHaveLength(0);
  }, 20000);

  it("a double click saves the payment once", async () => {
    const user = userEvent.setup();
    let release;
    mocks.rpc.mockImplementation((name) => new Promise((resolve) => { release = () => resolve({ data: name === "next_receipt_number" ? "RCT/2026-27/0002" : "", error: null }); }));
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record payment" });
    await choose(user, "Method", "Cash");
    const button = within(dialog).getByRole("button", { name: "Record payment" });
    fireEvent.click(button);
    fireEvent.click(button);
    release();
    await waitFor(() => expect(incomeCreates()).toHaveLength(1));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  }, 20000);

  it("two people at once: when the database refuses the second payment, its message shows and nothing is saved", async () => {
    mocks.createError = (name) => (name === "Income" ? { code: "23514", message: "This payment is 5000.00 more than the balance of 0.00. Nothing was saved." } : null);
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record payment" });
    await choose(user, "Method", "Bank transfer");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This payment is 5000.00 more than the balance of 0.00. Nothing was saved.");
    expect(incomeCreates()).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "Record payment" })).toBeInTheDocument();
  }, 20000);

  it("TDS reduces the balance and is shown apart from cash", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record payment" });
    const amount = within(dialog).getByLabelText(/Amount received/);
    await user.clear(amount);
    await user.type(amount, "4500");
    await user.type(within(dialog).getByLabelText("TDS deducted by client"), "500");
    await choose(user, "Method", "Bank transfer");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(incomeCreates()[0]).toMatchObject({ amount: 4500, tds_amount: 500, payment_type: "final" }));
    await waitFor(() => expect(payments().getByText("TDS deducted").nextSibling).toHaveTextContent("₹500.00"));
    expect(payments().getByText("Received").nextSibling).toHaveTextContent("₹7,500.00");
    expect(payments().getByText("Balance").nextSibling).toHaveTextContent("₹0.00");
  }, 20000);

  it("deleting a payment asks first, then the balance goes back up", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: /^Delete Advance payment of ₹3,000\.00/ }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("The balance goes back up by ₹3,000.00, and receipt RCT/2026-27/0001 is no longer valid.");
    await user.click(within(confirm).getByRole("button", { name: "Delete payment" }));
    await waitFor(() => expect(mocks.deletes).toEqual([["Income", "pay-1"]]));
    await waitFor(() => expect(payments().getByText("Balance").nextSibling).toHaveTextContent("₹8,000.00"));
    expect(payments().getByText("No payments recorded yet.")).toBeInTheDocument();
  }, 20000);

  it("an AED invoice asks for the rupees received; the balance stays in AED", async () => {
    mocks.store["Invoice:i1"] = { ...sent, client_id: "c-ae", currency: "AED", exchange_rate: 22.7, base_amount: 181600, base_currency: "INR" };
    delete mocks.store["Income:pay-1"];
    const user = userEvent.setup();
    await openPage("/invoices/i1");
    await user.click(payments().getByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record payment" });
    const amount = within(dialog).getByLabelText(/Amount received \(AED\)/);
    await user.clear(amount);
    await user.type(amount, "3000");
    await choose(user, "Method", "Bank transfer");
    const rupees = within(dialog).getByLabelText(/Amount received in ₹/);
    await user.clear(rupees);
    await user.type(rupees, "69000");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(incomeCreates()[0]).toMatchObject({ amount: 3000, currency: "AED", base_amount: 69000, exchange_rate: 23, base_currency: "INR" }));
    await waitFor(() => expect(payments().getByText("Balance").nextSibling).toHaveTextContent(/AED\s?5,000\.00/));
  }, 20000);
});

describe("payment schedule on the page", () => {
  it("50/30/20 fills the parts, prints in the preview, and must add up before sending", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    await fillOneItem(user);
    await user.click(screen.getByRole("button", { name: "50 / 30 / 20" }));
    expect(screen.getAllByLabelText("Part name").map((input) => input.value)).toEqual(["Advance", "Part 2", "Final"]);
    expect(screen.getByText("The parts add up to the total.")).toBeInTheDocument();
    expect(preview().getByText("Payment schedule")).toBeInTheDocument();
    expect(preview().getByText(/^Advance · ₹5,000\.00/)).toBeInTheDocument();
    const percent = screen.getAllByLabelText("Percentage")[2];
    await user.clear(percent);
    await user.type(percent, "10");
    expect(screen.getByText("The payment schedule adds up to 90%. It must be 100%.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The payment schedule adds up to 90%. It must be 100%.");
  }, 20000);
});

describe("an advance deducted before payments existed", () => {
  const withAdvance = {
    id: "i9", invoice_number: "INV/2026-27/0009", status: "sent", client_id: "c-in", issue_date: "2026-12-01", sent_date: "2026-12-01", due_date: "2099-12-31", currency: "INR",
    items: [{ description: "Website", unit: "", hsn_sac: "", quantity: 1, rate: 10000, amount: 10000 }],
    subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [], tax_amount: 0, total_amount: 10000, advance_paid: 4000, balance_due: 6000,
  };

  beforeEach(() => {
    mocks.store["Invoice:i9"] = { ...withAdvance };
    mocks.rpc.mockImplementation(async (name) => ({ data: name === "next_receipt_number" ? "RCT/2026-27/0003" : "INV/2026-27/0010", error: null }));
  });

  it("says the advance is not a payment, and Convert to payment makes the revised invoice and the payment, once", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/i9");
    expect(screen.getByText("₹4,000.00 advance is not recorded as a payment")).toBeInTheDocument();
    // It is converted, never carried into a revised copy.
    expect(screen.queryByRole("link", { name: "Create revised copy" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Convert to payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Convert advance to a payment" });
    expect(within(dialog).getByLabelText(/Date received/)).toHaveValue("2026-12-01");
    await user.click(within(dialog).getByRole("button", { name: "Convert to payment" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose how the advance was paid.");
    await choose(user, "Method", "Bank transfer");
    const convert = within(dialog).getByRole("button", { name: "Convert to payment" });
    await user.dblClick(convert);
    expect(await screen.findByRole("heading", { name: "INV/2026-27/0010" })).toBeInTheDocument();
    const invoices = mocks.creates.filter(([name]) => name === "Invoice").map(([, record]) => record);
    const incomes = mocks.creates.filter(([name]) => name === "Income").map(([, record]) => record);
    expect(invoices).toHaveLength(1);
    expect(incomes).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ id: "i9-advance", advance_paid: 0, balance_due: 10000, revises_invoice_id: "i9" });
    expect(incomes[0]).toMatchObject({ invoice_id: "i9-advance", amount: 4000, payment_type: "advance", method: "bank_transfer", receipt_number: "RCT/2026-27/0003" });
    expect(mocks.store["Invoice:i9"]).toMatchObject({ status: "cancelled", replaced_by_invoice_id: "i9-advance" });
    // The new invoice has nothing left to convert.
    expect(screen.queryByText(/advance is not recorded as a payment/)).not.toBeInTheDocument();
  }, 30000);

  it("a revised copy from the address does not keep the advance, says so, and cannot be sent", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new?copy=i9&mode=revise");
    expect(screen.getByRole("alert")).toHaveTextContent("This copy does not deduct it");
    expect(preview().queryByText("₹6,000.00")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((alert) => /use “Convert to payment” instead/.test(alert.textContent))).toBe(true));
    expect(mocks.creates.filter(([name]) => name === "Invoice")).toEqual([]);
  }, 20000);

  it("on a draft, it offers to stop deducting it", async () => {
    const user = userEvent.setup();
    mocks.store["Invoice:i9"] = { ...withAdvance, status: "draft", invoice_number: "" };
    await openPage("/invoices/i9");
    await user.click(screen.getByRole("button", { name: "Stop deducting it" }));
    expect(screen.getByRole("button", { name: "Removed: save the draft" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Convert to payment" })).not.toBeInTheDocument();
  }, 20000);

  it("explains why it cannot convert when the invoice already has payments", async () => {
    mocks.store["Income:p1"] = { id: "p1", invoice_id: "i9", amount: 1000, date_received: "2026-12-05", payment_type: "part", method: "upi", currency: "INR" };
    await openPage("/invoices/i9");
    expect(screen.getByText(/already has payments. Delete them first/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Convert to payment" })).not.toBeInTheDocument();
  }, 20000);
});

describe("add from services", () => {
  beforeEach(() => {
    mocks.store["Service:s1"] = { id: "s1", name: "Reels editing", default_unit: "reel", pricing_type: "fixed", is_active: true };
    mocks.store["ServiceRate:s1"] = { id: "s1", service_id: "s1", rate: 2500 };
  });

  it("fills the empty item with the service's name, unit and rate", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await screen.findByRole("combobox", { name: "Add from services" });
    await choose(user, "Add from services", /Reels editing/);
    expect(screen.getAllByLabelText("Description").map((field) => field.value)).toEqual(["Reels editing"]);
    expect(screen.getByLabelText("Unit")).toHaveValue("reel");
    expect(screen.getByLabelText("Rate")).toHaveValue(2500);
    await choose(user, "Add from services", /Reels editing/);
    expect(screen.getAllByLabelText("Description")).toHaveLength(2);
  }, 20000);

  it("an invoice in another currency gets no rate, and says so", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new?client=c-ae");
    await screen.findByRole("combobox", { name: "Add from services" });
    await choose(user, "Add from services", /Reels editing/);
    expect(screen.getByLabelText("Rate")).toHaveValue(null);
    expect(screen.getByText("Its rate is in INR. Type the rate in AED.")).toBeInTheDocument();
  }, 20000);
});

describe("access", () => {
  it("sends staff away", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderAt("/invoices/new");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});

describe("unbilled time on an invoice", () => {
  const log = (id, extra = {}) => ({ id, task_id: "t1", is_billable: true, duration_minutes: 120, start_time: "2026-12-02T09:00:00Z", end_time: "2026-12-02T11:00:00Z", ...extra });
  beforeEach(() => {
    mocks.store["Task:t1"] = { id: "t1", title: "Brand kit", client_id: "c-in" };
    mocks.store["TimeLog:l1"] = log("l1");
    mocks.store["TimeLog:l2"] = log("l2", { duration_minutes: 800 });
    mocks.store["TimeLog:running"] = log("running", { end_time: undefined });
    mocks.store["TimeLog:billed"] = log("billed", { already_invoiced: true });
  });

  it("lists the client's unbilled time, never a running timer, with Check time over 12 hours", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    const panel = within(await screen.findByRole("region", { name: "Unbilled time for this client" }));
    expect(await panel.findAllByRole("checkbox")).toHaveLength(2);
    expect(panel.getByText("Check time")).toBeInTheDocument();
    expect(panel.getByText(/This client has no hourly rate/)).toBeInTheDocument();
  }, 20000);

  it("adds the time as a line, marks it invoiced on save, and releases it when the line is removed", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    const panel = within(await screen.findByRole("region", { name: "Unbilled time for this client" }));
    await user.click((await panel.findAllByRole("checkbox"))[0]);
    await user.click(panel.getByRole("button", { name: /Add 1 entry to invoice/ }));
    expect(screen.getByDisplayValue("Brand kit: time worked")).toBeInTheDocument();
    expect(screen.getByText(/No rate yet/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.store["TimeLog:l1"].invoice_id).toBe("invoice-1"));
    expect(mocks.store["TimeLog:l2"].invoice_id).toBeUndefined();

    await user.click(await screen.findByRole("button", { name: "Remove item 1" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.store["TimeLog:l1"].invoice_id).toBeUndefined());
  }, 30000);

  it("warns before marking as sent when a time line has no rate", async () => {
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Kochi Foods");
    // Another line with a rate, so the total is more than 0.
    await fillOneItem(user);
    const panel = within(await screen.findByRole("region", { name: "Unbilled time for this client" }));
    await user.click((await panel.findAllByRole("checkbox"))[0]);
    await user.click(panel.getByRole("button", { name: /Add 1 entry to invoice/ }));
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByText("A time line has no rate")).toBeInTheDocument();
    await confirmWith(user, "Enter the rate");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(lastInvoiceWrite()).toBeUndefined();
  }, 30000);
});

describe("time billed only once", () => {
  const log = (id, extra = {}) => ({ id, task_id: "t1", is_billable: true, duration_minutes: 120, start_time: "2026-12-02T09:00:00Z", end_time: "2026-12-02T11:00:00Z", ...extra });
  const timeDraft = (id, extra = {}) => ({
    id, status: "draft", invoice_type: "invoice", client_id: "c-in", issue_date: todayISO(), due_days: 7, currency: "INR",
    items: [{ description: "Brand kit: time worked", unit: "hours", quantity: 2, rate: 1000, amount: 2000, time_log_ids: ["l1"] }],
    subtotal: 2000, total_amount: 2000, balance_due: 2000, ...extra,
  });
  beforeEach(() => {
    mocks.store["Task:t1"] = { id: "t1", title: "Brand kit", client_id: "c-in" };
    mocks.store["Task:t2"] = { id: "t2", title: "Retainer hours", client_id: "c-hr" };
  });

  it("fills the hourly rate from the client's budget_amount (150)", async () => {
    mocks.store["TimeLog:h1"] = log("h1", { task_id: "t2" });
    const user = userEvent.setup();
    await openPage("/invoices/new");
    await choose(user, "Client", "Hourly Studio");
    const panel = within(await screen.findByRole("region", { name: "Unbilled time for this client" }));
    await user.click((await panel.findAllByRole("checkbox"))[0]);
    await user.click(panel.getByRole("button", { name: /Add 1 entry to invoice/ }));
    expect(screen.getByDisplayValue("Retainer hours: time worked")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Rate").at(-1)).toHaveValue(150);
    expect(screen.queryByText(/No rate yet/)).toBeNull();
  }, 20000);

  it("refuses to send when a line's time is on another invoice, and names that invoice", async () => {
    mocks.store["Invoice:other"] = { id: "other", status: "sent", invoice_number: "INV/2026-27/0007" };
    mocks.store["TimeLog:l1"] = log("l1", { invoice_id: "other" });
    mocks.store["Invoice:d2"] = timeDraft("d2");
    const user = userEvent.setup();
    await openPage("/invoices/d2");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Item 1 (“Brand kit: time worked”): its time is already on invoice INV/2026-27/0007.");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.store["Invoice:d2"].status).toBe("draft");
    expect(mocks.store["TimeLog:l1"].invoice_id).toBe("other");
  }, 20000);

  it("refuses to send time marked as already invoiced", async () => {
    mocks.store["TimeLog:l1"] = log("l1", { already_invoiced: true });
    mocks.store["Invoice:d2"] = timeDraft("d2");
    const user = userEvent.setup();
    await openPage("/invoices/d2");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("its time is marked as already invoiced");
    expect(mocks.rpc).not.toHaveBeenCalled();
  }, 20000);

  it("two drafts with the same time: saving the second says the first has it, and it cannot be sent", async () => {
    mocks.store["Invoice:d1"] = timeDraft("d1");
    mocks.store["TimeLog:l1"] = log("l1", { invoice_id: "d1" });
    mocks.store["Invoice:d2"] = timeDraft("d2");
    const user = userEvent.setup();
    await openPage("/invoices/d2");
    fireEvent.change(screen.getByLabelText("Rate"), { target: { value: "1200" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("its time is already on another draft invoice");
    expect(mocks.store["TimeLog:l1"].invoice_id).toBe("d1");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("cannot be sent until you remove or correct this line"));
    expect(mocks.rpc).not.toHaveBeenCalled();
  }, 30000);

  it("does not send when linking the time fails", async () => {
    mocks.store["TimeLog:l1"] = log("l1");
    mocks.store["Invoice:d2"] = timeDraft("d2");
    mocks.updateError = (name, id) => (name === "TimeLog" && id === "l1" ? "permission denied" : null);
    const user = userEvent.setup();
    await openPage("/invoices/d2");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be marked as invoiced: permission denied");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.store["Invoice:d2"].status).toBe("draft");
  }, 20000);

  it("links the time before sending, then sends", async () => {
    mocks.store["TimeLog:l1"] = log("l1");
    mocks.store["Invoice:d2"] = timeDraft("d2");
    const user = userEvent.setup();
    await openPage("/invoices/d2");
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    await waitFor(() => expect(mocks.store["Invoice:d2"].status).toBe("sent"));
    expect(mocks.store["TimeLog:l1"].invoice_id).toBe("d2");
    const linked = mocks.updates.findIndex(([name]) => name === "TimeLog");
    const sent = mocks.updates.findIndex(([name, , patch]) => name === "Invoice" && patch.status === "sent");
    expect(linked).toBeLessThan(sent);
  }, 20000);

  it("a revision of the same invoice keeps its time and can be sent", async () => {
    mocks.store["Invoice:orig"] = timeDraft("orig", { status: "sent", invoice_number: "INV/2026-27/0001", sent_date: todayISO() });
    mocks.store["TimeLog:l1"] = log("l1", { invoice_id: "orig" });
    const user = userEvent.setup();
    await openPage("/invoices/new?copy=orig&mode=revise");
    expect(screen.getByDisplayValue("Brand kit: time worked")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark as sent" }));
    await confirmWith(user, "Mark as sent");
    await waitFor(() => expect(mocks.store["Invoice:orig"].status).toBe("cancelled"));
    const revised = Object.values(mocks.store).find((record) => record.revises_invoice_id === "orig");
    expect(revised.status).toBe("sent");
    expect(mocks.store["Invoice:orig"].replaced_by_invoice_id).toBe(revised.id);
    // Only one invoice was made: the draft saved first is the one that was sent.
    expect(mocks.creates.filter(([name]) => name === "Invoice")).toHaveLength(1);
  }, 20000);
});
