import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const service = vi.hoisted(() => ({
  listClientProfile: vi.fn(),
  listProfileChangeRequests: vi.fn(),
  listInvitations: vi.fn(),
  sendInvitation: vi.fn(),
  resendInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
}));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: service }));
// One stable user object, as the real auth context provides.
const auth = vi.hoisted(() => ({ user: { id: "c1", client_record_id: "acme", customer_owner: true } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => auth }));
const toaster = vi.hoisted(() => ({ toast: () => {} }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => toaster }));

import CustomerProfile from "./CustomerProfile";

describe("CustomerProfile portal access", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    service.listClientProfile.mockResolvedValue({ company_name: "Acme Foods" });
    service.listProfileChangeRequests.mockResolvedValue([]);
    service.listInvitations.mockResolvedValue([
      { id: "i1", full_name: "Priya Shah", email: "priya@acme.com", status: "accepted", customer_owner: true },
      { id: "i2", full_name: "", email: "ops@acme.com", status: "failed" },
    ]);
    service.sendInvitation.mockResolvedValue({ invitation: { id: "i3", full_name: "Raj", email: "raj@acme.com", status: "sent" } });
    service.resendInvitation.mockResolvedValue({});
  });

  it("shows each invited email address, not only the name", async () => {
    render(<CustomerProfile />);
    expect(await screen.findByText("priya@acme.com")).toBeInTheDocument();
    expect(screen.getByText(/Priya Shah/)).toBeInTheDocument();
    expect(screen.getByText("ops@acme.com")).toBeInTheDocument();
  });

  it("turns autofill off on the invitation fields", async () => {
    render(<CustomerProfile />);
    expect(await screen.findByLabelText("Colleague name")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Colleague email")).toHaveAttribute("autocomplete", "off");
  });

  it("asks before inviting, naming the email, person and company", async () => {
    render(<CustomerProfile />);
    await userEvent.type(await screen.findByLabelText("Colleague name"), "Raj");
    await userEvent.type(screen.getByLabelText("Colleague email"), "raj@acme.com");
    await userEvent.click(screen.getByRole("button", { name: "Invite colleague" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Send an invitation to raj@acme.com?" });
    expect(confirm).toHaveTextContent("For Acme Foods.");
    expect(confirm).toHaveTextContent("Name: Raj");
    await userEvent.click(within(confirm).getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(service.sendInvitation).toHaveBeenCalled());
    expect(service.sendInvitation).toHaveBeenCalledWith(expect.objectContaining({ email: "raj@acme.com", full_name: "Raj" }));
  });

  it("sends nothing when the invitation or a resend is cancelled", async () => {
    render(<CustomerProfile />);
    await userEvent.type(await screen.findByLabelText("Colleague email"), "raj@acme.com");
    await userEvent.click(screen.getByRole("button", { name: "Invite colleague" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: /Resend/ }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(service.sendInvitation).not.toHaveBeenCalled();
    expect(service.resendInvitation).not.toHaveBeenCalled();
  });
});
