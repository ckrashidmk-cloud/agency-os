import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { Proposal } = vi.hoisted(() => ({ Proposal: { create: vi.fn(), update: vi.fn() } }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { Proposal } } }));

import ProposalDialog from "./ProposalDialog";

const clients = [{ id: "c1", company_name: "Acme Corp" }, { id: "c2", company_name: "Globex" }];

function setup(props = {}) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  render(<ProposalDialog open onOpenChange={onOpenChange} onSaved={onSaved} lookups={{ clients }} {...props} />);
  return { onOpenChange, onSaved, user: userEvent.setup() };
}

describe("ProposalDialog", () => {
  beforeEach(() => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "AED" };
    Proposal.create.mockImplementation(async (data) => ({ id: "p-new", ...data }));
    Proposal.update.mockImplementation(async (id, data) => ({ id, ...data }));
  });

  it("creates a proposal with value/scope and the client's company name", async () => {
    const { user, onSaved, onOpenChange } = setup();
    expect(screen.getByLabelText("Value (AED)")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Title *"), "Q4 Retainer");
    await user.click(screen.getByRole("combobox", { name: "Client" }));
    await user.click(await screen.findByRole("option", { name: "Acme Corp" }));
    await user.type(screen.getByLabelText("Value (AED)"), "5000");
    await user.type(screen.getByLabelText("Scope"), "Social media for Q4");
    await user.click(screen.getByRole("button", { name: "Create Proposal" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Proposal.create).toHaveBeenCalledWith({
      title: "Q4 Retainer", client_id: "c1", status: "draft", value: 5000, valid_until: null, scope: "Social media for Q4",
      // The client has no currency of its own, so the workspace currency is stored.
      currency: "AED",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("edits an older record saved as amount/notes and writes value/scope", async () => {
    const proposal = { id: "p1", title: "Old", client_id: "c2", status: "sent", amount: 1200, notes: "Legacy scope" };
    const { user, onSaved } = setup({ proposal });
    expect(screen.getByLabelText("Value (AED)")).toHaveValue(1200);
    expect(screen.getByLabelText("Scope")).toHaveValue("Legacy scope");

    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Proposal.update).toHaveBeenCalledWith("p1", expect.objectContaining({ value: 1200, scope: "Legacy scope", client_id: "c2", status: "sent" }));
  });

  it("keeps the form open and shows the error when saving fails", async () => {
    Proposal.update.mockRejectedValue(new Error("permission denied"));
    const { user, onSaved, onOpenChange } = setup({ proposal: { id: "p1", title: "X", client_id: "c1" } });
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("permission denied");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText("Title *")).toHaveValue("X");
  });
});
