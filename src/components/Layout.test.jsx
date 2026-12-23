import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ user: { id: "u1", role: "admin", email: "a@example.com" } }));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({
  useWorkspaceSettings: () => ({ settings: { workspace_name: "Pumpkin" }, isModuleEnabled: () => true }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false }));

import Layout from "./Layout";

const ADMIN_ONLY = ["Proposals", "Invoices", "Financials", "Workflows", "Branding"];

function renderLayout(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<h1>Dashboard page</h1>} />
          <Route path="/tasks" element={<h1>Tasks page</h1>} />
          <Route path="/clients" element={<h1>Clients page</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

async function openMenu(user) {
  await user.click(screen.getByRole("button", { name: "Open menu" }));
  return screen.findByRole("dialog");
}

describe("phone menu", () => {
  beforeEach(() => {
    mocks.user = { id: "u1", role: "admin", email: "a@example.com" };
  });

  it("shows a top bar with the workspace name and a menu button", () => {
    renderLayout();
    expect(screen.getByRole("button", { name: "Open menu" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the same menu as a drawer", async () => {
    const user = userEvent.setup();
    renderLayout();
    const drawer = await openMenu(user);
    expect(within(drawer).getByRole("link", { name: "Tasks" })).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: "Settings" })).toBeInTheDocument();
    // While the drawer is open, Radix hides the rest of the page from assistive tech.
    expect(screen.getByRole("button", { name: "Open menu", hidden: true })).toHaveAttribute("aria-expanded", "true");
  });

  it("closes after choosing a page", async () => {
    const user = userEvent.setup();
    renderLayout();
    const drawer = await openMenu(user);
    await user.click(within(drawer).getByRole("link", { name: "Clients" }));
    expect(await screen.findByRole("heading", { name: "Clients page" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    renderLayout();
    await openMenu(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes when tapping outside", async () => {
    // The page behind a modal has pointer-events: none; tap the dimmed overlay like a real finger would.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLayout();
    const drawer = await openMenu(user);
    const overlay = drawer.previousElementSibling;
    expect(overlay).toHaveAttribute("data-state", "open");
    await user.click(overlay);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("admin-only links", () => {
  it("shows admin pages to admins in the sidebar and the drawer", async () => {
    mocks.user = { id: "u1", role: "admin" };
    const user = userEvent.setup();
    renderLayout();
    const sidebar = screen.getAllByRole("navigation", { name: "Main" })[0];
    for (const label of ADMIN_ONLY) expect(within(sidebar).getByRole("link", { name: label })).toBeInTheDocument();
    const drawer = await openMenu(user);
    for (const label of ADMIN_ONLY) expect(within(drawer).getByRole("link", { name: label })).toBeInTheDocument();
  });

  it("hides admin pages from staff in the sidebar and the drawer", async () => {
    mocks.user = { id: "u2", role: "user" };
    const user = userEvent.setup();
    renderLayout();
    const sidebar = screen.getAllByRole("navigation", { name: "Main" })[0];
    for (const label of ADMIN_ONLY) expect(within(sidebar).queryByRole("link", { name: label })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole("link", { name: "Tasks" })).toBeInTheDocument();
    const drawer = await openMenu(user);
    for (const label of ADMIN_ONLY) expect(within(drawer).queryByRole("link", { name: label })).not.toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: "Content Calendar" })).toBeInTheDocument();
  });
});
