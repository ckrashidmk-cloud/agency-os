// Saving an existing client with the optional portal invitation boxes empty or half typed.
// These tests click the real Save Changes button, so the form's own field checks run
// (the browser's constraint validation, which jsdom also applies): a "required" box
// in the invitation section would stop the save, as it did in the live app.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Stable values, as the real hooks give: a new object on each render would reload the form forever.
const mocks = vi.hoisted(() => ({ send: vi.fn(), auth: { user: { id: "u1", role: "admin" } }, settings: { settings: {}, saveSettings: async () => {} }, toast: { toast: () => {} } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => mocks.settings }));
vi.mock("@/lib/dataClient", () => {
  const entity = () => ({ list: async () => [], filter: async () => ({ items: [] }), get: async () => null, update: async (id, patch) => ({ id, ...patch }), create: async (data) => data });
  return { db: { entities: new Proxy({}, { get: () => entity() }) } };
});
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { listInvitations: async () => [], listRequests: async () => [], sendInvitation: mocks.send } }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/components/branding/LogoUploader", () => ({ default: () => null }));

import ClientDialog from "./ClientDialog";

const CLIENT = { id: "c1", company_name: "Asha Foods", contact_person: "Asha", phone: "+91 98470 12345", status: "active" };

function open(onSave) {
  return render(<ClientDialog open onOpenChange={() => {}} client={CLIENT} users={[]} onSave={onSave} showCustomerInvitations portalStatus="none" />);
}
const form = () => document.getElementById("client-dialog-form");

beforeEach(() => { mocks.send.mockReset(); });

describe("saving an existing client", () => {
  it("changes one box, leaves the invitation email empty, and saves", async () => {
    const onSave = vi.fn(async (data) => ({ id: "c1", ...data }));
    const user = userEvent.setup();
    open(onSave);
    const contact = await screen.findByPlaceholderText("Anjali Menon");
    await user.clear(contact);
    await user.type(contact, "Asha Menon");
    expect(screen.getByLabelText("Email", { selector: "#portal-invite-email" })).toHaveValue("");
    // The form passes the browser's own checks, and the invitation boxes are not part of it.
    expect(form().checkValidity()).toBe(true);
    expect(screen.getByLabelText("Email", { selector: "#portal-invite-email" }).form).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ contact_person: "Asha Menon" })));
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("a half-typed invitation email or name never blocks saving the client", async () => {
    const onSave = vi.fn(async (data) => ({ id: "c1", ...data }));
    const user = userEvent.setup();
    open(onSave);
    await user.type(await screen.findByLabelText("Customer name"), "Asha");
    await user.type(screen.getByLabelText("Email", { selector: "#portal-invite-email" }), "asha@");
    expect(form().checkValidity()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("Enter in the invitation boxes neither saves the client nor sends an invitation", async () => {
    const onSave = vi.fn(async (data) => ({ id: "c1", ...data }));
    const user = userEvent.setup();
    open(onSave);
    await user.type(await screen.findByLabelText("Customer name"), "Asha{Enter}");
    await user.type(screen.getByLabelText("Email", { selector: "#portal-invite-email" }), "asha@ashafoods.in{Enter}");
    expect(onSave).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("the email is checked only when Send customer invitation is pressed", async () => {
    const user = userEvent.setup();
    open(vi.fn());
    const email = await screen.findByLabelText("Email", { selector: "#portal-invite-email" });
    await user.type(email, "asha@");
    await user.click(screen.getByRole("button", { name: "Send customer invitation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a full email address, like name@company.in.");
    expect(mocks.send).not.toHaveBeenCalled();
    await user.type(email, "ashafoods.in");
    expect(screen.queryByText(/Enter a full email address/)).toBeNull();
  });
});
