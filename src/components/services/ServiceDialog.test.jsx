import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { Service, ServiceRate } = vi.hoisted(() => ({
  Service: { create: vi.fn(), update: vi.fn() },
  ServiceRate: { get: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { Service, ServiceRate } } }));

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
    ServiceRate.get.mockReset().mockResolvedValue(null);
    ServiceRate.create.mockReset().mockImplementation(async (data) => data);
    ServiceRate.update.mockReset().mockImplementation(async (id, data) => ({ id, ...data }));
  });

  it("creates an hourly service with pricing_type and default_amount", async () => {
    const { user, onSaved, onOpenChange } = setup();
    await user.type(screen.getByLabelText("Name *"), "SEO Audit");
    await user.click(screen.getByRole("combobox", { name: "Pricing Type" }));
    await user.click(await screen.findByRole("option", { name: "Hourly rate" }));
    await user.type(screen.getByLabelText("Hourly Rate (₹)"), "1500");
    await user.click(screen.getByRole("button", { name: "Create Service" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Service.create).toHaveBeenCalledWith({
      name: "SEO Audit", category: "other", pricing_type: "hourly", default_amount: 1500, default_unit: "", description: "", is_active: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("edits an older record saved as price/unit and writes the page's field names", async () => {
    const service = { id: "s1", name: "Logo", category: "design", price: 800, unit: "hour", is_active: false };
    const { user, onSaved } = setup({ service });
    expect(screen.getByLabelText("Hourly Rate (₹)")).toHaveValue(800);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(Service.update).toHaveBeenCalledWith("s1", expect.objectContaining({
      pricing_type: "hourly", default_amount: 800, category: "design", is_active: false,
    }), { base: expect.objectContaining({ id: "s1" }) });
  });

  it("after the database update, the rate goes to the admin-only ServiceRate and leaves the service", async () => {
    const service = { id: "s1", name: "Posts", category: "social_media", pricing_type: "fixed", default_amount: 500 };
    const { user, onSaved } = setup({ service, ratesReady: true, rate: 650 });
    expect(screen.getByLabelText("Default Amount (₹)")).toHaveValue(650);
    expect(screen.getByText("Only admins can see the amount.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Default unit"), "post");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(ServiceRate.create).toHaveBeenCalledWith({ id: "s1", service_id: "s1", rate: 650 });
    expect(Service.update).toHaveBeenCalledWith("s1", expect.objectContaining({ default_amount: null, default_unit: "post" }), { base: service });
    // The rate is saved before the amount leaves the service.
    expect(ServiceRate.create.mock.invocationCallOrder.at(-1)).toBeLessThan(Service.update.mock.invocationCallOrder.at(-1));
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
