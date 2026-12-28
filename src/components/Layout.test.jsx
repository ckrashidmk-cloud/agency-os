import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "u1", role: "admin", email: "a@example.com" },
  checkSchemaOnce: vi.fn(() => Promise.resolve({ status: "ok" })),
  disabledModules: [],
  newRequests: 0,
  countArgs: [],
}));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({
  useWorkspaceSettings: () => ({ settings: { workspace_name: "Pumpkin" }, isModuleEnabled: (key) => !mocks.disabledModules.includes(key) }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false }));
vi.mock("@/lib/useNewRequestCount", () => ({ useNewRequestCount: (...args) => { mocks.countArgs.push(args); return mocks.newRequests; } }));
vi.mock("@/lib/schemaCheck", () => ({ checkSchemaOnce: (...args) => mocks.checkSchemaOnce(...args) }));

import Layout from "./Layout";

const ADMIN_ONLY = ["Proposals", "Invoices", "Financials", "Recurring expenses", "Workflows", "Branding"];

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

describe("grouped menu", () => {
  beforeEach(() => { mocks.disabledModules = []; });

  const groupsIn = (nav) => within(nav).getAllByRole("group").map((group) => ({
    heading: group.getAttribute("aria-labelledby") && within(nav).getByText((_, el) => el?.id === group.getAttribute("aria-labelledby")).textContent,
    links: within(group).getAllByRole("link").map((link) => link.getAttribute("aria-label") || link.textContent),
  }));

  it("shows admins every link under its heading, with Settings last", () => {
    mocks.user = { id: "u1", role: "admin" };
    renderLayout();
    expect(groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0])).toEqual([
      { heading: "Work", links: ["Dashboard", "My Day", "Tasks", "Client requests", "Content Calendar", "Time Tracking", "Projects"] },
      { heading: "Sales", links: ["Leads", "Proposals", "Invoices", "Recurring invoices", "Statements", "Clients", "Services"] },
      { heading: "Money", links: ["Financials", "Recurring expenses", "Targets", "Reports"] },
      { heading: "Team", links: ["Staff", "Payroll", "Daily updates"] },
      { heading: "Setup", links: ["Workflows", "Branding", "Settings"] },
    ]);
  });

  it("drops headings with no visible links for staff and for switched-off modules", () => {
    mocks.user = { id: "u2", role: "user" };
    mocks.disabledModules = ["targets", "staff", "reports", "payroll"];
    renderLayout();
    const groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.map((group) => group.heading)).toEqual(["Work", "Sales", "Setup"]);
    expect(groups.find((group) => group.heading === "Sales").links).toEqual(["Leads", "Clients", "Services"]);
    expect(groups.find((group) => group.heading === "Setup").links).toEqual(["Settings"]);
  });

  it("staff have Reports under Work (their own time and tasks); admins have it under Money only", () => {
    mocks.user = { id: "u2", role: "user" };
    renderLayout();
    const work = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]).find((group) => group.heading === "Work");
    expect(work.links).toContain("Reports");
    expect(within(screen.getAllByRole("navigation", { name: "Main" })[0]).getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/time-reports");
  });

  it("staff see Payroll (their own payslips) under Team", () => {
    mocks.user = { id: "u2", role: "user" };
    mocks.disabledModules = [];
    renderLayout();
    const groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.find((group) => group.heading === "Team").links).toEqual(["Staff", "Payroll", "Daily updates"]);
  });

  it("Leads is first under Sales, for staff too, and follows its own module switch", () => {
    mocks.user = { id: "u2", role: "user" };
    mocks.disabledModules = [];
    renderLayout();
    let groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.find((group) => group.heading === "Sales").links[0]).toBe("Leads");
    cleanup();
    mocks.disabledModules = ["leads"];
    renderLayout();
    groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.find((group) => group.heading === "Sales").links).not.toContain("Leads");
  });

  it("Reports follows the Financials module switch", () => {
    mocks.user = { id: "u1", role: "admin" };
    mocks.disabledModules = ["financials"];
    renderLayout();
    const groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.find((group) => group.heading === "Money").links).toEqual(["Targets"]);
  });

  it("Recurring invoices and Statements follow the Invoices module switch", () => {
    mocks.user = { id: "u1", role: "admin" };
    mocks.disabledModules = ["invoices"];
    renderLayout();
    const groups = groupsIn(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect(groups.find((group) => group.heading === "Sales").links).toEqual(["Leads", "Proposals", "Clients", "Services"]);
  });

  it("collapsed: icons only, each link named for screen readers and shown in a tooltip", async () => {
    mocks.user = { id: "u1", role: "admin" };
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    const sidebar = screen.getAllByRole("navigation", { name: "Main" })[0];
    const tasks = within(sidebar).getByRole("link", { name: "Tasks" });
    expect(tasks).not.toHaveTextContent("Tasks");
    expect(within(sidebar).queryByText("Work", { selector: "p" })).not.toBeInTheDocument();
    await user.hover(tasks);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Tasks");
  });
});

describe("phone New Task button", () => {
  beforeEach(() => { mocks.disabledModules = []; mocks.user = { id: "u1", role: "admin" }; });

  it("links to New Task, is hidden from tablet up, and leaves room under the page", () => {
    renderLayout();
    const button = screen.getByRole("link", { name: "New task" });
    expect(button).toHaveAttribute("href", "/tasks?new=1");
    expect(button).toHaveClass("fixed", "md:hidden", "h-14", "w-14");
    expect(screen.getByRole("heading", { name: "Dashboard page" }).parentElement).toHaveClass("max-md:pb-24");
  });

  it("is not shown when the Tasks module is off", () => {
    mocks.disabledModules = ["tasks"];
    renderLayout();
    expect(screen.queryByRole("link", { name: "New task" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Dashboard page" }).parentElement).not.toHaveClass("max-md:pb-24");
  });

  it("the menu button is a 44px tap target and the page never scrolls sideways", () => {
    renderLayout();
    expect(screen.getByRole("button", { name: "Open menu" })).toHaveClass("h-11", "w-11");
    expect(screen.getByRole("main")).toHaveClass("overflow-x-hidden");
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

describe("database update banner", () => {
  beforeEach(() => {
    mocks.user = { id: "u1", role: "admin", email: "a@example.com" };
    mocks.checkSchemaOnce.mockReset();
    mocks.checkSchemaOnce.mockResolvedValue({ status: "ok" });
  });

  it("renders the page without waiting for the check", () => {
    mocks.checkSchemaOnce.mockReturnValue(new Promise(() => {}));
    renderLayout();
    expect(screen.getByRole("heading", { name: "Dashboard page" })).toBeInTheDocument();
    expect(screen.queryByText("Database update needed")).not.toBeInTheDocument();
    expect(mocks.checkSchemaOnce).toHaveBeenCalledWith("u1");
  });

  it("lists the migrations to run and checks again on request", async () => {
    mocks.checkSchemaOnce.mockResolvedValueOnce({ status: "missing", migrations: ["20261228100000_portal_posts.sql", "20261229000000_client_approved_changes.sql"] });
    const user = userEvent.setup();
    renderLayout();
    const banner = (await screen.findByText("Database update needed")).closest("[role=alert]");
    expect(banner).toHaveTextContent("20261228100000_portal_posts.sql");
    expect(banner).toHaveTextContent("20261229000000_client_approved_changes.sql");
    mocks.checkSchemaOnce.mockResolvedValueOnce({ status: "ok" });
    await user.click(within(banner).getByRole("button", { name: "Check again" }));
    expect(mocks.checkSchemaOnce).toHaveBeenLastCalledWith("u1", { force: true });
    await waitFor(() => expect(screen.queryByText("Database update needed")).not.toBeInTheDocument());
  });

  it("names the schema check migration when the check function is missing", async () => {
    mocks.checkSchemaOnce.mockResolvedValue({ status: "missing", migrations: ["20261231000000_schema_check.sql"] });
    renderLayout();
    expect(await screen.findByText("20261231000000_schema_check.sql")).toBeInTheDocument();
  });

  it("shows nothing when the check could not run", async () => {
    mocks.checkSchemaOnce.mockResolvedValue({ status: "unknown" });
    renderLayout();
    await waitFor(() => expect(mocks.checkSchemaOnce).toHaveBeenCalled());
    expect(screen.queryByText("Database update needed")).not.toBeInTheDocument();
  });

  it("never runs for staff", () => {
    mocks.user = { id: "u2", role: "user" };
    renderLayout();
    expect(mocks.checkSchemaOnce).not.toHaveBeenCalled();
  });
});

describe("Client requests in the menu", () => {
  beforeEach(() => { mocks.disabledModules = []; mocks.newRequests = 0; mocks.countArgs = []; mocks.user = { id: "u1", role: "admin" }; });

  it("shows the number of new requests on the link", () => {
    mocks.newRequests = 3;
    renderLayout();
    const link = within(screen.getAllByRole("navigation", { name: "Main" })[0]).getByRole("link", { name: /Client requests/ });
    expect(link).toHaveAttribute("href", "/client-requests");
    expect(within(link).getByLabelText("3 new")).toHaveTextContent("3");
  });

  it("no number when there is nothing new, and no count at all when the page is switched off", () => {
    renderLayout();
    expect(screen.queryByLabelText(/new$/)).toBeNull();
    cleanup();
    mocks.countArgs = [];
    mocks.disabledModules = ["client-requests"];
    renderLayout();
    expect(screen.queryByRole("link", { name: /Client requests/ })).toBeNull();
    expect(mocks.countArgs.every(([enabled]) => enabled === false)).toBe(true);
  });
});
