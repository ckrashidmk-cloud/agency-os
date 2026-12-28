// "Our own company" on the client form: admins only; one client at a time.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Stable objects, as the real providers give.
const mocks = vi.hoisted(() => {
  const users = { admin: { user: { id: "u1", role: "admin" } }, user: { user: { id: "u2", role: "user" } } };
  return { role: "admin", users, settings: { settings: {}, saveSettings: async () => {} } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => mocks.users[mocks.role] }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => mocks.settings }));
vi.mock("@/lib/dataClient", () => {
  const entity = () => ({ list: async () => [], filter: async () => ({ items: [] }), get: async () => null, update: async (id, patch) => ({ id, ...patch }), create: async (data) => data });
  return { db: { entities: new Proxy({}, { get: () => entity() }) } };
});
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { listInvitations: async () => [], listRequests: async () => [] } }));
const toast = { toast: () => {} };
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => toast }));
vi.mock("@/components/branding/LogoUploader", () => ({ default: () => null }));

import ClientDialog from "./ClientDialog";

const PUMPK = { id: "c-pumpk", company_name: "Pumpk", is_own_company: true };
const KOCHI = { id: "c-kochi", company_name: "Kochi Foods" };

beforeEach(() => { mocks.role = "admin"; });

describe("Our own company", () => {
  it("an admin marks a client, is told the mark moves from the other one, and it is saved", async () => {
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={KOCHI} ownCompany={PUMPK} onSave={onSave} />);
    const box = await screen.findByRole("checkbox", { name: "Our own company" });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(screen.getByRole("status")).toHaveTextContent("Pumpk is marked as our own company now. Saving moves the mark to this client.");
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ is_own_company: true })));
  });

  it("shows the mark on the client that has it", async () => {
    render(<ClientDialog open onOpenChange={() => {}} client={PUMPK} ownCompany={PUMPK} onSave={async () => {}} />);
    expect(await screen.findByRole("checkbox", { name: "Our own company" })).toBeChecked();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("staff never see it and never send it", async () => {
    mocks.role = "user";
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={PUMPK} ownCompany={PUMPK} onSave={onSave} />);
    await screen.findByDisplayValue("Pumpk");
    expect(screen.queryByRole("checkbox", { name: "Our own company" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("is_own_company");
  });
});
