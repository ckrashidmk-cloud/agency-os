// "When this client sends work" and the portal status, on the client form.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => {
  const users = { admin: { user: { id: "u1", role: "admin" } }, user: { user: { id: "u2", role: "user" } } };
  return { role: "admin", users, settings: { settings: {}, saveSettings: async () => {} }, invite: vi.fn() };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => mocks.users[mocks.role] }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => mocks.settings }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => [],
    filter: async () => ({ items: name === "Project" ? [{ id: "p1", name: "Retainer 2027" }] : [] }),
    get: async () => null,
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => data,
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { listInvitations: async () => [], listRequests: async () => [], inviteCustomer: mocks.invite } }));
const toast = { toast: () => {} };
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => toast }));
vi.mock("@/components/branding/LogoUploader", () => ({ default: () => null }));

import ClientDialog from "./ClientDialog";

const USERS = [
  { id: "s1", full_name: "Anu", role: "user", status: "active" },
  { id: "s2", full_name: "Old Staff", role: "user", status: "inactive" },
  { id: "cu", full_name: "A Customer", role: "customer", status: "active" },
];
const RETAINER = { id: "c1", company_name: "Asha Foods", budget_type: "monthly" };

beforeEach(() => { mocks.role = "admin"; mocks.invite.mockClear(); });

describe("When this client sends work", () => {
  it("is Ask me first for every client until an admin changes it", async () => {
    render(<ClientDialog open onOpenChange={() => {}} client={{ id: "c2", company_name: "Bala" }} users={USERS} onSave={async () => {}} />);
    expect(await screen.findByRole("radio", { name: /Ask me first/ })).toBeChecked();
    expect(screen.queryByLabelText("Staff member")).toBeNull();
  });

  it("suggests Straight to task on a monthly retainer, but never switches it on by itself", async () => {
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={onSave} />);
    expect(await screen.findByRole("note")).toHaveTextContent("This client is on a monthly retainer. You may want Straight to task.");
    expect(screen.getByRole("radio", { name: /Ask me first/ })).toBeChecked();
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ intake_mode: "ask" })));
  });

  it("Straight to task: staff member (active staff only), project, days and jobs each month are saved", async () => {
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={onSave} />);
    await user.click(await screen.findByRole("button", { name: "Use Straight to task" }));
    const staff = screen.getByLabelText("Staff member");
    expect([...staff.options].map((option) => option.textContent)).toEqual(["Nobody yet (I will choose)", "Anu"]);
    await user.selectOptions(staff, "s1");
    await waitFor(() => expect(screen.getByRole("option", { name: "Retainer 2027" })).toBeInTheDocument());
    await user.selectOptions(screen.getByLabelText("Project (optional)"), "p1");
    await user.type(screen.getByLabelText("Days to finish, if no date is given"), "3");
    await user.type(screen.getByLabelText("Jobs included each month (optional)"), "12");
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      intake_mode: "task", intake_staff_id: "s1", intake_project_id: "p1", intake_days: "3", intake_monthly_jobs: "12",
    })));
  });

  it("refuses jobs each month that are not a whole number of at least 1", async () => {
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={{ ...RETAINER, intake_mode: "task" }} users={USERS} onSave={onSave} />);
    await user.type(await screen.findByLabelText("Jobs included each month (optional)"), "0");
    await user.click(screen.getByRole("button", { name: /save/i }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("staff never see the setting and never send it", async () => {
    mocks.role = "user";
    const onSave = vi.fn(async (data) => data);
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={{ ...RETAINER, intake_mode: "task", intake_monthly_jobs: "5" }} users={USERS} onSave={onSave} />);
    await screen.findByDisplayValue("Asha Foods");
    expect(screen.queryByRole("group", { name: "When this client sends work" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    for (const field of ["intake_mode", "intake_staff_id", "intake_project_id", "intake_days", "intake_monthly_jobs"]) expect(onSave.mock.calls[0][0]).not.toHaveProperty(field);
  });

  it("keeps the choice while the window loses and regains focus", async () => {
    const user = userEvent.setup();
    render(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={async () => {}} />);
    await user.click(await screen.findByRole("radio", { name: /Quote first/ }));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("radio", { name: /Quote first/ })).toBeChecked();
  });
});

describe("Customer portal (optional)", () => {
  it("No portal is plain information, never a warning, and nothing is sent by itself", async () => {
    render(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={async () => {}} showCustomerInvitations portalStatus="none" />);
    expect(await screen.findByText("No portal")).toBeInTheDocument();
    expect(screen.getByText("Customer portal (optional)")).toBeInTheDocument();
    expect(await screen.findByText("No portal. Nothing more is needed.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.invite).not.toHaveBeenCalled();
  });
  it("Invited and Portal active", async () => {
    const { rerender } = render(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={async () => {}} showCustomerInvitations portalStatus="invited" />);
    expect(await screen.findByText("Invited")).toBeInTheDocument();
    rerender(<ClientDialog open onOpenChange={() => {}} client={RETAINER} users={USERS} onSave={async () => {}} showCustomerInvitations portalStatus="active" />);
    expect(await screen.findByText("Portal active")).toBeInTheDocument();
  });
});
