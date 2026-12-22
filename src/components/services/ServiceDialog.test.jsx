import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { Service } = vi.hoisted(() => ({ Service: { create: vi.fn(), update: vi.fn() } }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { Service } } }));

import ServiceDialog from "./ServiceDialog";

function setup(props = {}) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  render(<ServiceDialog open onOpenChange={onOpenChange} onSaved={onSaved} {...props} />);
  return { onOpenChange, onSaved, user: userEvent.setup() };
}

describe("ServiceDialog", () => {
  beforeEach(() => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
    Service.create.mockImplementation(async (data) => ({ id: "s-new", ...data }));
    Service.update.mockImplementation(async (id, data) => ({ id, ...data }));
  });

  it("creates an hourly service with pricing_type and default_amount", async () => {
    const { user, onSaved, onOpenChange } = setup();
    await user.type(screen.getByLabelText("Name *"), "SEO Audit");
    await user.click(screen.getByRole("combobox", { name: "Pricing Type" }));
    await user.click(await screen.findByRole("option", { name: "Hourly rate" }));
    await user.type(screen.getByLabelText("Hourly Rate (INR)"), "1500");
    await user.click(screen.getByRole("button", { name: "Create Service" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Service.create).toHaveBeenCalledWith({
      name: "SEO Audit", category: "other", pricing_type: "hourly", default_amount: 1500, description: "", is_active: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("edits an older record saved as price/unit and writes the page's field names", async () => {
    const service = { id: "s1", name: "Logo", category: "design", price: 800, unit: "hour", is_active: false };
    const { user, onSaved } = setup({ service });
    expect(screen.getByLabelText("Hourly Rate (INR)")).toHaveValue(800);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Service.update).toHaveBeenCalledWith("s1", expect.objectContaining({
      pricing_type: "hourly", default_amount: 800, category: "design", is_active: false,
    }));
  });

  it("keeps the form open and shows the error when saving fails", async () => {
    Service.create.mockRejectedValue(new Error("Network down"));
    const { user, onSaved, onOpenChange } = setup();
    await user.type(screen.getByLabelText("Name *"), "Retainer");
    await user.click(screen.getByRole("button", { name: "Create Service" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
