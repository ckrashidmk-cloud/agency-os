import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const DONE_LOGS = [
  { id: "l1", task_id: "t1", user_id: "admin-1", date: "2026-12-20", duration_minutes: 60, end_time: "2026-12-20T10:00:00Z", start_time: "2026-12-20T09:00:00Z" },
  { id: "l2", task_id: "t2", user_id: "admin-1", date: "2026-12-20", duration_minutes: 30, end_time: "2026-12-20T11:00:00Z", start_time: "2026-12-20T10:30:00Z" },
];
const TASKS = [
  // The task's own client wins over its project's.
  { id: "t1", title: "Fixed task", client_id: "c1", project_id: "p2", assigned_to: "admin-1" },
  { id: "t2", title: "Project task", client_id: "", project_id: "p2", assigned_to: "admin-1" },
];
const CLIENTS = [{ id: "c1", company_name: "Acme" }, { id: "c2", company_name: "Beta" }];
const PROJECTS = [{ id: "p2", name: "Beta site", client_id: "c2" }];

const mocks = vi.hoisted(() => ({
  logs: [],
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/lib/dataClient", () => ({
  db: {
    entities: {
      TimeLog: {
        list: async () => mocks.logs,
        create: (...args) => mocks.create(...args),
        update: (...args) => mocks.update(...args),
        delete: (...args) => mocks.remove(...args),
      },
      Task: { list: async () => TASKS },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: [], clients: CLIENTS, projects: PROJECTS, userMap: {},
    clientMap: Object.fromEntries(CLIENTS.map((c) => [c.id, c])),
    projectMap: Object.fromEntries(PROJECTS.map((p) => [p.id, p])),
  }),
}));

import TimeTracking from "./TimeTracking";

const runningFor = (minutes) => ({
  id: "run", task_id: "t1", user_id: "admin-1", date: "2026-12-23", is_billable: true,
  start_time: new Date(Date.now() - minutes * 60000).toISOString(),
});

beforeEach(() => {
  mocks.logs = [...DONE_LOGS];
  mocks.create.mockReset();
  mocks.update.mockReset();
  mocks.remove.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("time entry client", () => {
  it("comes from the task first, then from its project", async () => {
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const fixedRow = (await screen.findByText("Fixed task")).closest("tr");
    expect(within(fixedRow).getByText("Acme · Beta site")).toBeInTheDocument();
    const projectRow = screen.getByText("Project task").closest("tr");
    expect(within(projectRow).getByText("Beta · Beta site")).toBeInTheDocument();
  });
});

describe("timer and entry errors", () => {
  it("keeps the timer on screen and explains when stopping fails", async () => {
    mocks.logs = [runningFor(20), ...DONE_LOGS];
    mocks.update.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Stop Timer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not stop the timer. It is still running, so try again. (Network down)");
    expect(screen.getByText("Currently tracking")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop Timer" })).toBeEnabled();
  });

  it("explains when starting fails", async () => {
    mocks.create.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await screen.findByText("Fixed task");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Acme · Beta site · Fixed task" }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the timer.");
    expect(screen.queryByText("Currently tracking")).not.toBeInTheDocument();
  });

  it("keeps the manual entry open with what was typed when saving fails", async () => {
    mocks.create.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await screen.findByText("Fixed task");
    await user.click(screen.getByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Beta · Beta site · Project task" }));
    await user.type(within(dialog).getByPlaceholderText("1.5"), "2");
    await user.click(within(dialog).getByRole("button", { name: "Save Entry" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not save this time entry. (Network down)");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText("1.5")).toHaveValue(2);
  });

  it("explains when deleting an entry fails", async () => {
    mocks.remove.mockRejectedValue(new Error("Not allowed"));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const row = (await screen.findByText("Fixed task")).closest("tr");
    await user.click(within(row).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not delete the time entry. It has not been removed. (Not allowed)");
    expect(screen.getByText("Fixed task")).toBeInTheDocument();
  });
});

describe("long-running timer", () => {
  it("asks after 4 hours without stopping the timer, and Stop stops it", async () => {
    mocks.logs = [runningFor(5 * 60), ...DONE_LOGS];
    mocks.update.mockResolvedValue({});
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const notice = (await screen.findByText("Still working on this?")).closest("[role=status]");
    expect(notice).toHaveTextContent("running for 5h");
    expect(mocks.update).not.toHaveBeenCalled();
    await user.click(within(notice).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("run", expect.objectContaining({ duration_minutes: expect.any(Number) })));
  });

  it("does not ask before 4 hours", async () => {
    mocks.logs = [runningFor(3 * 60), ...DONE_LOGS];
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await screen.findByText("Currently tracking");
    expect(screen.queryByText("Still working on this?")).not.toBeInTheDocument();
  });
});

describe("invoiced time", () => {
  it("an admin marks old billable time as already invoiced; nothing is guessed", async () => {
    mocks.logs = [{ ...DONE_LOGS[0], is_billable: true }, { ...DONE_LOGS[1], is_billable: true, invoice_id: "inv-1" }];
    mocks.update.mockResolvedValue({});
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const unbilled = (await screen.findByText("Fixed task")).closest("tr");
    const onInvoice = screen.getByText("Project task").closest("tr");
    expect(within(onInvoice).getByText("On an invoice")).toBeInTheDocument();
    expect(within(onInvoice).queryByRole("button", { name: "Mark as already invoiced" })).toBeNull();
    await userEvent.click(within(unbilled).getByRole("button", { name: "Mark as already invoiced" }));
    expect(mocks.update).toHaveBeenCalledWith("l1", { already_invoiced: true }, { base: expect.objectContaining({ id: "l1" }) });
  });

  it('shows "Check time" on an entry over 12 hours', async () => {
    mocks.logs = [{ ...DONE_LOGS[0], duration_minutes: 13 * 60 }];
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const row = (await screen.findByText("Fixed task")).closest("tr");
    expect(within(row).getByText("Check time")).toBeInTheDocument();
  });
});
