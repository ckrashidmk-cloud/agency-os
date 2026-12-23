import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/clients/ClientDialog", () => ({ default: () => null }));

import InvoiceDialog from "./InvoiceDialog";

const clients = [
  { id: "c-in", company_name: "Kochi Foods" },
  { id: "c-ae", company_name: "Dubai Gold", currency: "AED" },
];

function setup(props = {}) {
  const onSave = vi.fn(async () => {});
  render(<InvoiceDialog open onOpenChange={() => {}} lookups={{ clients, projects: [], tasks: [] }} onSave={onSave} {...props} />);
  return { onSave, user: userEvent.setup() };
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

async function fillItem(user, amount) {
  await user.type(screen.getByLabelText("Item 1 description"), "Campaign");
  const rate = screen.getByLabelText("Item 1 rate");
  await user.clear(rate);
  await user.type(rate, String(amount));
}

describe("InvoiceDialog currency", () => {
  beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

  it("INR client: stores INR and asks for no rate", async () => {
    const { user, onSave } = setup();
    await choose(user, "Client", "Kochi Foods");
    await fillItem(user, 10000);
    expect(screen.queryByText(/Exchange rate/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create Invoice" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ currency: "INR", total_amount: 10000 });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("base_amount");
  });

  it("AED client: saves the rate and the base amount", async () => {
    const { user, onSave } = setup();
    await choose(user, "Client", "Dubai Gold");
    await fillItem(user, 1000);
    expect(screen.getByText("Rate (AED)")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Exchange rate: 1 AED = ₹"), "22.7");
    expect(screen.getByText("Counts as ₹22,700.00 in totals.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create Invoice" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ currency: "AED", total_amount: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" });
  });

  it("AED without a rate: a draft saves, a sent invoice is blocked", async () => {
    const { user, onSave } = setup();
    await choose(user, "Client", "Dubai Gold");
    await fillItem(user, 1000);
    await choose(user, "Status", "Sent");
    expect(screen.getByRole("alert")).toHaveTextContent("Add the exchange rate, or keep this invoice as a draft.");
    expect(screen.getByRole("button", { name: "Create Invoice" })).toBeDisabled();
    await choose(user, "Status", "Draft");
    await user.click(screen.getByRole("button", { name: "Create Invoice" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ currency: "AED", status: "draft", exchange_rate: null, base_amount: null });
  });

  it("a saved invoice keeps its currency after the client's currency changes", async () => {
    const invoice = { id: "i1", invoice_number: "INV-9", client_id: "c-ae", currency: "INR", status: "draft", items: [{ description: "Old work", quantity: 1, rate: 500 }], total_amount: 500 };
    const { user, onSave } = setup({ invoice });
    expect(screen.getByText(/kept from when this invoice was created/)).toBeInTheDocument();
    expect(screen.queryByText(/Exchange rate/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].currency).toBe("INR");
  });

  it("an older invoice with no currency is not given one", async () => {
    const invoice = { id: "i2", invoice_number: "INV-1", client_id: "c-ae", status: "paid", items: [{ description: "Legacy", quantity: 1, rate: 900 }], total_amount: 900 };
    const { user, onSave } = setup({ invoice });
    expect(screen.getByText("Total: ₹900.00")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("currency");
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("base_amount");
  });
});
