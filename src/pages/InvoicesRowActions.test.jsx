import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({ store: {}, deletes: [], toasts: [] }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  const all = (name) => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value);
  const entity = (name) => ({
    list: async () => all(name),
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    filter: async () => ({ items: [] }),
    delete: async (id) => { mocks.deletes.push([name, id]); delete mocks.store[`${name}:${id}`]; },
    update: async (id, patch) => ({ id, ...patch }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/hooks/useLookups", () => {
  const clients = [{ id: "c1", company_name: "Kochi Foods", contact_person: "Anu" }];
  return { useLookups: () => ({ clients, clientMap: { c1: clients[0] }, users: [], projects: [], userMap: {}, projectMap: {}, loaded: true }) };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: (t) => mocks.toasts.push(t) }) }));
vi.mock("@/components/invoices/invoicePdfActions", () => ({ downloadInvoicePdf: vi.fn(), printInvoicePdf: vi.fn() }));

import Invoices from "./Invoices";
import { downloadInvoicePdf, printInvoicePdf } from "@/components/invoices/invoicePdfActions";
import { deleteDraftInvoice, invoiceWhatsappMessage } from "@/lib/invoiceActions";

const base = {
  client_id: "c1", currency: "INR", issue_date: "2026-12-01", due_date: "2099-12-31", items: [{ description: "Design", quantity: 1, rate: 10000, amount: 10000 }],
  subtotal: 10000, discount_amount: 0, taxable_amount: 10000, taxes: [], tax_amount: 0, total_amount: 10000, advance_paid: 0, balance_due: 10000,
};
const INVOICES = {
  draft: { ...base, id: "d1", status: "draft", invoice_number: "" },
  sent: { ...base, id: "s1", status: "sent", invoice_number: "INV/2026-27/0001" },
  part: { ...base, id: "p1", status: "sent", invoice_number: "INV/2026-27/0002" },
  overdue: { ...base, id: "o1", status: "sent", invoice_number: "INV/2026-27/0003", due_date: "2026-01-01" },
  paid: { ...base, id: "f1", status: "paid", paid_by_payments: true, invoice_number: "INV/2026-27/0004" },
  cancelled: { ...base, id: "x1", status: "cancelled", invoice_number: "INV/2026-27/0005" },
};
const PAYMENTS = [
  { id: "pay-part", invoice_id: "p1", amount: 4000, date_received: "2026-12-05", currency: "INR" },
  { id: "pay-full", invoice_id: "f1", amount: 10000, date_received: "2026-12-06", currency: "INR", receipt_number: "RCT/2026-27/0009" },
];

function Where() { const location = useLocation(); return <p data-testid="where">{location.pathname}{location.search}</p>; }
const renderList = () => render(
  <MemoryRouter initialEntries={["/invoices"]}>
    <Routes>
      <Route path="/invoices" element={<Invoices />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);
const menuFor = async (user, name) => {
  await user.click(await screen.findByRole("button", { name: `More actions for ${name}` }));
  const menu = await screen.findByRole("menu");
  return { menu, items: within(menu).getAllByRole("menuitem").map((item) => item.textContent) };
};

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.deletes = [];
  mocks.toasts = [];
  Object.values(INVOICES).forEach((invoice) => { mocks.store[`Invoice:${invoice.id}`] = invoice; });
  PAYMENTS.forEach((payment) => { mocks.store[`Income:${payment.id}`] = payment; });
});
afterEach(() => vi.clearAllMocks());

describe("invoice row actions by status", () => {
  it("draft: Mark as sent, then View, Edit, Duplicate, Export as PDF, Print and a red Delete", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("link", { name: "Mark as sent: Draft" })).toHaveAttribute("href", "/invoices/d1?action=send");
    const { menu, items } = await menuFor(user, "Draft");
    expect(items).toEqual(["View", "Edit", "Duplicate", "Export as PDF", "Print", "Delete"]);
    expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveClass("text-destructive");
    expect(within(menu).getByRole("menuitem", { name: "Duplicate" })).toHaveAttribute("href", "/invoices/new?copy=d1&mode=duplicate");
  });

  it("sent: Record payment, and the menu for an open invoice with no payments", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("button", { name: "Record payment: INV/2026-27/0001" })).toBeInTheDocument();
    const { menu, items } = await menuFor(user, "INV/2026-27/0001");
    expect(items).toEqual(["View", "Duplicate", "Export as PDF", "Print", "Copy WhatsApp message", "Mark as paid", "Pay online", "Create revised copy", "Cancel invoice"]);
    expect(within(menu).getByRole("menuitem", { name: "Cancel invoice" })).toHaveAttribute("href", "/invoices/s1?action=cancel");
    expect(within(menu).getByRole("menuitem", { name: "Create revised copy" })).toHaveAttribute("href", "/invoices/new?copy=s1&mode=revise");
  });

  it("part paid: no revise or cancel once a payment exists, and no Pay online", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("button", { name: "Record payment: INV/2026-27/0002" })).toBeInTheDocument();
    const { items } = await menuFor(user, "INV/2026-27/0002");
    expect(items).toEqual(["View", "Duplicate", "Export as PDF", "Print", "Copy WhatsApp message", "Mark as paid"]);
  });

  it("overdue: Record payment, with revise and cancel while nothing is paid", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("button", { name: "Record payment: INV/2026-27/0003" })).toBeInTheDocument();
    const { items } = await menuFor(user, "INV/2026-27/0003");
    expect(items).toContain("Create revised copy");
    expect(items).toContain("Cancel invoice");
  });

  it("paid: View, with Receipts, Duplicate, Export as PDF and Print", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("link", { name: "View: INV/2026-27/0004" })).toHaveAttribute("href", "/invoices/f1");
    const { items } = await menuFor(user, "INV/2026-27/0004");
    expect(items).toEqual(["Receipts", "Duplicate", "Export as PDF", "Print"]);
  });

  it("cancelled: View, with Duplicate, Export as PDF and Print", async () => {
    const user = userEvent.setup();
    renderList();
    expect(await screen.findByRole("link", { name: "View: INV/2026-27/0005" })).toBeInTheDocument();
    const { items } = await menuFor(user, "INV/2026-27/0005");
    expect(items).toEqual(["Duplicate", "Export as PDF", "Print"]);
  });

  it("the menu opens and works from the keyboard", async () => {
    const user = userEvent.setup();
    renderList();
    const trigger = await screen.findByRole("button", { name: "More actions for INV/2026-27/0005" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus());
    await user.keyboard("{ArrowDown}{Enter}");
    expect(downloadInvoicePdf).toHaveBeenCalledWith(expect.objectContaining({ id: "x1" }), expect.anything(), expect.anything(), expect.any(Function));
  });
});

describe("row behaviour", () => {
  it("clicking a row opens the invoice; its buttons and menu do not", async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(await screen.findByRole("button", { name: "More actions for INV/2026-27/0005" }));
    await user.click(await screen.findByRole("menuitem", { name: "Print" }));
    expect(printInvoicePdf).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("where")).not.toBeInTheDocument();
    await user.click(screen.getAllByText("Kochi Foods")[0]);
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/invoices\/(d1|s1|p1|o1|f1|x1)$/);
  });

  it("Delete asks first, naming the client and amount, then deletes only the draft", async () => {
    const user = userEvent.setup();
    renderList();
    await menuFor(user, "Draft");
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("Delete the draft invoice for Kochi Foods (₹10,000.00)?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(mocks.deletes).toEqual([["Invoice", "d1"]]));
  });

  it("Copy WhatsApp message only copies the text", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderList();
    await menuFor(user, "INV/2026-27/0002");
    await user.click(screen.getByRole("menuitem", { name: "Copy WhatsApp message" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe("Hi Anu,\nInvoice INV/2026-27/0002\nTotal: ₹10,000.00\nReceived: ₹4,000.00\nBalance: ₹6,000.00\nDue date: 31 Dec 2099\nThank you!");
    expect(mocks.toasts.at(-1)).toMatchObject({ title: "Message copied", description: "Paste it into WhatsApp. Nothing was sent." });
  });

  it("on phones each invoice is a card with the same actions", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} });
    try {
      renderList();
      const list = await screen.findByRole("list", { name: "Invoices" });
      expect(within(list).getAllByRole("listitem")).toHaveLength(6);
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(within(list).getByRole("button", { name: "More actions for Draft" })).toHaveClass("h-11", "w-11");
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});

describe("the save code", () => {
  it("never deletes a sent invoice, whatever the menu showed", async () => {
    await expect(deleteDraftInvoice("s1")).rejects.toThrow("Only drafts can be deleted");
    expect(mocks.deletes).toEqual([]);
    await deleteDraftInvoice("d1");
    expect(mocks.deletes).toEqual([["Invoice", "d1"]]);
  });

  it("the WhatsApp text leaves out the due date once paid", () => {
    const text = invoiceWhatsappMessage(INVOICES.paid, { payable: 10000, received: 10000, balance: 0, tds: 0 }, "Anu");
    expect(text).not.toContain("Due date");
    expect(text).toContain("Balance: ₹0.00");
  });
});
