import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ clients: [], dialogProps: null, disabled: [] }));

vi.mock("@/lib/dataClient", () => ({
  db: { entities: { Client: { list: async () => mocks.clients } } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({
  useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: (key) => !mocks.disabled.includes(key) }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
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
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit", "Open calendar", "Delete"]);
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
