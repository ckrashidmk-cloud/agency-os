import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  users: [],
  invitations: [],
  members: [],
  activate: vi.fn(),
  setStatus: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => (name === "User" ? mocks.users : []),
    filter: async () => ({ items: [] }),
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({
  staffInvitationService: {
    list: async () => mocks.invitations,
    listMembers: async () => mocks.members,
    activate: mocks.activate,
    setStatus: mocks.setStatus,
    resendVerification: vi.fn(),
    send: vi.fn(),
  },
}));
vi.mock("@/lib/remoteWorkService", () => ({
  remoteWorkService: { listProfiles: async () => [], listAvailability: async () => [], getSettings: async () => ({}) },
}));
vi.mock("@/lib/authService", () => ({ authService: { requestPasswordReset: vi.fn() } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import Staff from "./Staff";

const VERIFIED = "2026-12-02T09:00:00Z";

describe("Staff page activation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Verified email, membership still pending (invitation expired before acceptance).
    mocks.users = [{ id: "u1", email: "asha@example.com", full_name: "Asha Nair", status: "pending", invitation_status: "pending" }];
    mocks.members = [{ id: "u1", email_confirmed_at: VERIFIED, membership_status: "pending" }];
    mocks.invitations = [{ id: "inv1", email: "asha@example.com", role: "user", status: "expired", expires_at: "2026-11-30T00:00:00Z" }];
    mocks.activate.mockResolvedValue({ status: "active" });
  });

  it("shows Needs activation (not Account active) and activates after confirming the email", async () => {
    const user = userEvent.setup();
    render(<Staff />, { wrapper: MemoryRouter });

    const invitesTable = await screen.findByRole("table");
    const row = within(invitesTable).getByText("asha@example.com").closest("tr");
    expect(within(row).getByText("Needs activation")).toBeInTheDocument();
    expect(within(invitesTable).queryByText("Account active")).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Resend" })).not.toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: "Activate account" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Activate the account for asha@example.com?" });
    expect(mocks.activate).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Activate account" }));
    await waitFor(() => expect(mocks.activate).toHaveBeenCalledWith("u1"));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Account activated" }));
  });

  it("does nothing when the confirmation is cancelled", async () => {
    const user = userEvent.setup();
    render(<Staff />, { wrapper: MemoryRouter });
    const row = (await screen.findByRole("table")).querySelector("tbody tr");
    await user.click(within(row).getByRole("button", { name: "Activate account" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("shows Account active with password reset once the membership is active", async () => {
    mocks.users = [{ id: "u1", email: "asha@example.com", full_name: "Asha Nair", status: "active", invitation_status: "pending" }];
    mocks.members = [{ id: "u1", email_confirmed_at: VERIFIED, membership_status: "active" }];
    const user = userEvent.setup();
    render(<Staff />, { wrapper: MemoryRouter });
    // The account is active, so its old expired invitation is in history.
    expect(await screen.findByText("No open invitations.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show history (1)" }));
    const row = (await screen.findByRole("table")).querySelector("tbody tr");
    expect(within(row).getByText("Account active")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Send password reset" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Activate account" })).not.toBeInTheDocument();
  });
});
