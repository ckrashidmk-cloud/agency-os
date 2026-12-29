// A timer on a finished (Done) task: reopen it first, by the approval rules, and
// Done tasks stay out of the timer's task list unless searched for.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ user: null, tasks: [], rpc: vi.fn(), taskUpdate: vi.fn() }));
vi.mock("@/lib/supabaseClient", async (importOriginal) => ({
  ...(await importOriginal()),
  requireSupabase: () => ({ rpc: (...args) => mocks.rpc(...args) }),
}));
vi.mock("@/lib/dataClient", () => ({
  db: {
    entities: {
      TimeLog: { list: async () => [], filter: async () => ({ items: [] }), delete: async () => {} },
      Task: { list: async () => mocks.tasks, update: (...args) => mocks.taskUpdate(...args) },
      Invoice: { list: async () => [] },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: [], clients: [{ id: "c1", company_name: "Dubai Gold" }], projects: [],
    userMap: {
      "staff-1": { id: "staff-1", full_name: "Abhijith", reporting_manager_id: "manager-1" },
      "manager-1": { id: "manager-1", full_name: "Shirin" },
    },
    clientMap: { c1: { id: "c1", company_name: "Dubai Gold" } }, projectMap: {},
  }),
}));
vi.mock("@/components/ConfirmDialog", () => ({ confirmAction: async () => true }));

import TimeTracking from "./TimeTracking";

const OPEN = { id: "t1", title: "Logo", client_id: "c1", assigned_to: "staff-1", status: "in_progress" };
const DONE = { id: "t2", title: "Menu card", client_id: "c1", assigned_to: "staff-1", status: "done", reviewer_id: "manager-1" };
const started = { id: "run-1", task_id: "t2", user_id: "admin-1", start_time: new Date().toISOString() };

beforeEach(() => {
  mocks.tasks = [OPEN, DONE];
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: started, error: null });
  mocks.taskUpdate.mockReset();
  mocks.taskUpdate.mockResolvedValue({ ...DONE, status: "in_progress" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const renderPage = async () => {
  render(<TimeTracking />, { wrapper: MemoryRouter });
  await screen.findByRole("combobox");
};
const options = async (user) => {
  await user.click(screen.getByRole("combobox"));
  return (await screen.findAllByRole("option")).map((option) => option.textContent);
};

describe("the timer's task list", () => {
  it("leaves Done tasks out until they are searched for", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    const user = userEvent.setup();
    await renderPage();
    expect(await options(user)).toEqual(["Dubai Gold · Logo"]);
    await user.keyboard("{Escape}");
    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "menu");
    expect(await options(user)).toEqual(["Dubai Gold · Menu card (Done)"]);
  });
});

describe("starting a timer on a Done task", () => {
  it("asks to reopen it first; Reopen and start moves it to In Progress, then starts the timer", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "menu");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Menu card/ }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));

    expect(await screen.findByText("This task is finished. Reopen it first?")).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Reopen and start" }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("start_timer", expect.anything()));
    expect(mocks.taskUpdate).toHaveBeenCalledWith("t2", { status: "in_progress" });
    expect(mocks.taskUpdate.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
  });

  it("Cancel starts nothing and leaves the task Done", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "menu");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Menu card/ }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("the assignee may not reopen their own finished task: told who can, and no timer starts", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "menu");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Menu card/ }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));

    expect(await screen.findByText("This task is finished. Reopen it first?")).toBeInTheDocument();
    expect(screen.getByText(/Only the reviewer, the assignee's manager or an admin can reopen a finished task/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reopen and start" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "OK" }));
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("when the database refuses the reopen, says so and starts no timer", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.taskUpdate.mockRejectedValue(new Error("You don't have permission to change this."));
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "menu");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Menu card/ }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    await user.click(await screen.findByRole("button", { name: "Reopen and start" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reopen Menu card, so no timer was started. (You don't have permission to change this.)");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("an open task starts straight away, with no question", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.rpc.mockResolvedValue({ data: { ...started, task_id: "t1" }, error: null });
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Logo/ }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("start_timer", expect.anything()));
    expect(screen.queryByText("This task is finished. Reopen it first?")).not.toBeInTheDocument();
  });
});
