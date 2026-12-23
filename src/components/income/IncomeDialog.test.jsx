import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import IncomeDialog from "./IncomeDialog";

const clients = [{ id: "c-ae", company_name: "Dubai Gold", currency: "AED" }, { id: "c-in", company_name: "Kochi Foods" }];
const invoices = [{ id: "inv1", invoice_number: "INV-7", client_id: "c-ae", currency: "AED", total_amount: 1000, status: "sent" }];

function setup(props = {}) {
  const onSave = vi.fn(async () => {});
  render(<IncomeDialog open onOpenChange={() => {}} clients={clients} invoices={invoices} onSave={onSave} {...props} />);
  return { onSave, user: userEvent.setup() };
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

describe("IncomeDialog currency", () => {
  beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

  it("AED: asks for the amount received in ₹ and saves it as the base amount", async () => {
    const { user, onSave } = setup();
    await choose(user, "Client", "Dubai Gold");
    expect(screen.getByLabelText("Amount (AED) *")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Amount (AED) *"), "1000");
    await user.type(screen.getByLabelText("Amount received in ₹"), "22500");
    expect(screen.getByLabelText("Exchange rate: 1 AED = ₹")).toHaveValue(22.5);
    await user.click(screen.getByRole("button", { name: "Log Income" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ amount: 1000, currency: "AED", base_amount: 22500, exchange_rate: 22.5, base_currency: "INR" });
  });

  it("linked invoice: takes the invoice's currency", async () => {
    const { user, onSave } = setup();
    await choose(user, "Source", "Invoice payment");
    await choose(user, "Linked invoice", /INV-7/);
    expect(screen.getByText(/from the linked invoice/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Amount (AED) *"), "1000");
    await user.click(screen.getByRole("button", { name: "Log Income" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ invoice_id: "inv1", currency: "AED", base_amount: null });
  });

  it("INR: no rate is asked for", async () => {
    const { user } = setup();
    await choose(user, "Client", "Kochi Foods");
    expect(screen.queryByLabelText("Amount received in ₹")).not.toBeInTheDocument();
  });
});
