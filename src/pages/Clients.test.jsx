import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  clients: [], dialogProps: null, disabled: [], role: "admin", check: { status: "ok" },
  rpc: vi.fn(), linkStates: [], confirm: vi.fn(), toast: vi.fn(),
}));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: null,
  isDevelopmentAuthBypass: false,
  isSupabaseConfigured: true,
  requireSupabase: () => ({
    rpc: (...args) => mocks.rpc(...args),
    from: () => ({ select: async () => ({ data: mocks.linkStates, error: null }) }),
  }),
}));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/components/ConfirmDialog", () => ({ confirmAction: (...args) => mocks.confirm(...args) }));

vi.mock("@/lib/dataClient", () => ({
  db: { entities: { Client: { list: async () => mocks.clients } } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: `${mocks.role}-1`, role: mocks.role } }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({
  useWorkspaceSettings: () => ({ settings: { workspace_name: "Pumpkin Media" }, isModuleEnabled: (key) => !mocks.disabled.includes(key) }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/clients/ClientDialog", () => ({ default: (props) => { mocks.dialogProps = props; return null; } }));
vi.mock("@/components/clients/DeleteClientDialog", () => ({ default: () => null }));

import Clients from "./Clients";

const ACME = {
  id: "c1",
  company_name: "Acme",
  status: "active",
  logo_url: "https://cdn.example.com/acme.png",
  email: "hello@acme.test",
  phone: "+91 98470 12345",
  whatsapp_number: "+971 50 123 4567",
  website: "acme.test",
};

beforeEach(() => {
  mocks.clients = [ACME];
  mocks.dialogProps = null;
  mocks.disabled = [];
  mocks.role = "admin";
  mocks.check = { status: "ok" };
  mocks.linkStates = [];
  mocks.rpc.mockReset();
  mocks.confirm.mockReset();
  mocks.toast.mockReset();
});

const renderClients = () => render(<MemoryRouter><Clients /></MemoryRouter>);

describe("client cards", () => {
  it("shows the logo whole, on a white padded background", async () => {
    renderClients();
    const logo = await screen.findByRole("img", { name: "Acme logo" });
    expect(logo).toHaveClass("object-contain", "bg-white", "p-1");
    expect(logo).not.toHaveClass("object-cover");
  });

  it("makes email, phone, WhatsApp and website clickable", async () => {
    renderClients();
    expect(await screen.findByRole("link", { name: "Email Acme at hello@acme.test" })).toHaveAttribute("href", "mailto:hello@acme.test");
    expect(screen.getByRole("link", { name: "Call Acme on +91 98470 12345" })).toHaveAttribute("href", "tel:+919847012345");
    const whatsapp = screen.getByRole("link", { name: /WhatsApp Acme/ });
    expect(whatsapp).toHaveAttribute("href", "https://wa.me/971501234567");
    expect(whatsapp).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("link", { name: /Open Acme's website/ })).toHaveAttribute("href", "https://acme.test/");
  });

  it("has New task as the main button, and Edit, Open calendar and Delete in More actions", async () => {
    const user = userEvent.setup();
    renderClients();
    expect(await screen.findByRole("link", { name: "New task: Acme" })).toHaveAttribute("href", "/tasks?new=1&client=c1");
    await user.click(screen.getByRole("button", { name: "More actions for Acme" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit", "Open calendar", "Paste from WhatsApp", "Copy request link", "Send on WhatsApp", "Make new link", "Delete"]);
    expect(within(menu).getByRole("menuitem", { name: "Open calendar" })).toHaveAttribute("href", "/content-calendar?client=c1");
  });

  it("hides a quick button when its module is switched off", async () => {
    mocks.disabled = ["content-calendar"];
    renderClients();
    const user = userEvent.setup();
    expect(await screen.findByRole("link", { name: "New task: Acme" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions for Acme" }));
    expect(within(await screen.findByRole("menu")).queryByRole("menuitem", { name: "Open calendar" })).not.toBeInTheDocument();
  });

  it("clicking a contact link does not open the client form; the name button does", async () => {
    const user = userEvent.setup();
    renderClients();
    await user.click(await screen.findByRole("link", { name: "Email Acme at hello@acme.test" }));
    expect(mocks.dialogProps.open).toBe(false);
    await user.click(screen.getByRole("button", { name: "Acme" }));
    expect(mocks.dialogProps.open).toBe(true);
    expect(mocks.dialogProps.client).toMatchObject({ id: "c1" });
  });
});

describe("client request link", () => {
  const CODE = "a".repeat(64);
  const openMenu = async (user) => {
    await user.click(await screen.findByRole("button", { name: "More actions for Acme" }));
    return screen.findByRole("menu");
  };
  // The link states load after the page. Open the menu, and if the item is not
  // there yet, close it and look again: each try opens it exactly once, so a slow
  // run never clicks it open and shut by accident.
  const openMenuWith = async (user, label) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const menu = await openMenu(user);
      const item = within(menu).queryByRole("menuitem", { name: label });
      if (item) return item;
      if (Date.now() > deadline) throw new Error(`The menu never showed "${label}".`);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  it("staff see only Paste from WhatsApp, never the link actions", async () => {
    mocks.role = "user";
    const user = userEvent.setup();
    renderClients();
    const menu = await openMenu(user);
    const labels = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toContain("Paste from WhatsApp");
    expect(labels.filter((label) => /link|Send on WhatsApp/.test(label))).toEqual([]);
  });

  it("before the database update, admins don't see the link actions", async () => {
    mocks.check = { status: "missing", migrations: ["20270113000000_request_links.sql"] };
    const user = userEvent.setup();
    renderClients();
    const menu = await openMenu(user);
    expect(within(menu).queryByRole("menuitem", { name: "Copy request link" })).not.toBeInTheDocument();
  });

  it("Copy request link copies /r/<code>, with no client id in it", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ code: CODE, enabled: true }], error: null });
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    renderClients();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Copy request link" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/r/${CODE}`));
    expect(mocks.rpc).toHaveBeenCalledWith("admin_request_link", { target_client_id: "c1" });
    expect(writeText.mock.calls[0][0]).not.toContain("c1");
  });

  it("Send on WhatsApp opens WhatsApp to the client's number with a short message and the link", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ code: CODE, enabled: true }], error: null });
    const tab = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab);
    const user = userEvent.setup();
    renderClients();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Send on WhatsApp" }));
    await vi.waitFor(() => expect(tab.location.replace).toHaveBeenCalled());
    const url = new URL(tab.location.replace.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe("https://wa.me/971501234567");
    expect(url.searchParams.get("text")).toContain(`/r/${CODE}`);
    expect(tab.opener).toBeNull();
  });

  it("Make new link asks first, then copies the new link", async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.rpc.mockResolvedValue({ data: "b".repeat(64), error: null });
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const user = userEvent.setup();
    renderClients();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Make new link" }));
    await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("admin_new_request_link", { target_client_id: "c1" }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Make a new request link for Acme?", description: expect.stringContaining("The old link stops working at once.") }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/r/${"b".repeat(64)}`);
  });

  it("Turn off link asks first; a turned-off link offers Turn on link instead of Copy and Send", async () => {
    mocks.linkStates = [{ client_id: "c1", enabled: true }];
    mocks.confirm.mockResolvedValue(true);
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    const user = userEvent.setup();
    renderClients();
    await user.click(await openMenuWith(user, "Turn off link"));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("admin_set_request_link_enabled", { target_client_id: "c1", turn_on: false }), { timeout: 5000 });
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true, confirmLabel: "Turn off link" }));
    const menu = (await openMenuWith(user, "Turn on link")).closest('[role="menu"]');
    const labels = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toContain("Turn on link");
    expect(labels).not.toContain("Copy request link");
    expect(labels).not.toContain("Send on WhatsApp");
  });
});
