import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ user: { id: "admin-1", role: "admin" } }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));

import ProjectDialog from "./ProjectDialog";

const clients = [{ id: "c-ae", company_name: "Dubai Gold", currency: "AED" }];

async function create(user) {
  await user.type(screen.getByPlaceholderText("Website Redesign"), "Launch");
  await user.click(screen.getByRole("combobox", { name: "Client" }));
  await user.click(await screen.findByRole("option", { name: "Dubai Gold" }));
}

describe("project currency", () => {
  beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

  it("admin: a new project stores its client's currency and an optional rate", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    const onSave = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={clients} onSave={onSave} />);
    await create(user);
    expect(screen.getByText("Budget (AED)")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("10000"), "1000");
    await user.type(screen.getByLabelText("Exchange rate: 1 AED = ₹"), "22.7");
    await user.click(screen.getByRole("button", { name: "Create Project" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ currency: "AED", budget: 1000, base_amount: 22700, base_currency: "INR" });
  });

  it("staff: sends no currency, budget or rate (the database fills in the client's currency)", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    const onSave = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={clients} onSave={onSave} />);
    await create(user);
    expect(screen.queryByText(/Budget/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Exchange rate/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create Project" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const saved = onSave.mock.calls[0][0];
    for (const field of ["currency", "budget", "exchange_rate", "base_amount", "base_currency"]) expect(saved).not.toHaveProperty(field);
  });
});
