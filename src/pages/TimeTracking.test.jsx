import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
  user: { id: "admin-1", role: "admin" },
  users: [],
  clients: [],
  confirm: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

// The database as it was before 20270118000000: no timer functions, so the app saves
// timers the old way (the fallback that old pages also use).
vi.mock("@/lib/supabaseClient", async (importOriginal) => ({
  ...(await importOriginal()),
  requireSupabase: () => ({ rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) }),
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
      Invoice: { list: async () => [{ id: "inv-1", invoice_number: "INV/2026-27/0007" }] },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: mocks.users, clients: mocks.clients, projects: PROJECTS,
    userMap: Object.fromEntries(mocks.users.map((u) => [u.id, u])),
    clientMap: Object.fromEntries(mocks.clients.map((c) => [c.id, c])),
    projectMap: Object.fromEntries(PROJECTS.map((p) => [p.id, p])),
  }),
}));
vi.mock("@/components/ConfirmDialog", () => ({ confirmAction: (...args) => mocks.confirm(...args) }));

import TimeTracking from "./TimeTracking";

const runningFor = (minutes) => ({
  id: "run", task_id: "t1", user_id: "admin-1", date: "2026-12-23", is_billable: true,
  start_time: new Date(Date.now() - minutes * 60000).toISOString(),
});

beforeEach(() => {
  mocks.logs = [...DONE_LOGS];
  mocks.user = { id: "admin-1", role: "admin", full_name: "Asha" };
  mocks.users = [{ id: "admin-1", full_name: "Asha", role: "admin" }, { id: "staff-1", full_name: "Sam", role: "user" }, { id: "cust-1", full_name: "Customer", role: "customer" }];
  mocks.clients = [...CLIENTS];
  mocks.confirm.mockReset();
  mocks.confirm.mockResolvedValue(true);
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

  describe("at midday", () => {
  atMidday();
  it("keeps the manual entry open with what was typed when saving fails", async () => {
    mocks.create.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await screen.findByText("Fixed task");
    await user.click(screen.getByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Beta · Beta site · Project task");
    await user.type(within(dialog).getByLabelText("Note"), "Banner sizes");
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not save this time entry. (Network down)");
    expect(screen.getByRole("dialog", { name: "Add time" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Note")).toHaveValue("Banner sizes");
  });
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
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("run", expect.objectContaining({ duration_minutes: expect.any(Number) }), { base: expect.objectContaining({ id: "run" }) }));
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
    expect(within(onInvoice).getByText("On invoice INV/2026-27/0007")).toBeInTheDocument();
    expect(within(onInvoice).queryByRole("button", { name: /^Edit/ })).toBeNull();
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

describe("a timer that ran 8 hours or more", () => {
  it("Stop asks for the real time and saves nothing until it is entered", async () => {
    mocks.logs = [runningFor(9 * 60), ...DONE_LOGS];
    mocks.update.mockResolvedValue({});
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await userEvent.click((await screen.findAllByRole("button", { name: /^Stop/ }))[0]);
    expect(await screen.findByRole("dialog", { name: "Enter the real time" })).toHaveTextContent("Fixed task: this timer has run for 9h");
    expect(mocks.update).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel, keep it running" }));
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("a shorter timer stops at once, as before", async () => {
    mocks.logs = [runningFor(30), ...DONE_LOGS];
    mocks.update.mockResolvedValue({});
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await userEvent.click((await screen.findAllByRole("button", { name: /^Stop/ }))[0]);
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("run", expect.objectContaining({ end_time: expect.any(String) }), { base: expect.objectContaining({ id: "run" }) }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

const chooseOption = async (user, trigger, name) => {
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name }));
};
const openEdit = async (user, task = "Fixed task") => {
  await user.click(await screen.findByRole("button", { name: `Edit time entry for ${task}` }));
  return screen.findByRole("dialog", { name: "Edit time entry" });
};

describe("Edit a time entry", () => {
  // 20 Dec, 09:00 to 10:00 in this browser's time.
  const local = (time) => new Date(`2026-12-20T${time}:00`).toISOString();
  beforeEach(() => {
    mocks.logs = [
      { ...DONE_LOGS[0], start_time: local("09:00"), end_time: local("10:00"), is_billable: true },
      // Later in the day, so moving the first entry's end to 11:00 overlaps nothing.
      { ...DONE_LOGS[1], start_time: local("12:30"), end_time: local("13:00") },
    ];
    mocks.update.mockResolvedValue({});
  });

  it("a link from Reports (?edit=<id>) opens that entry's Edit form", async () => {
    render(<MemoryRouter initialEntries={["/time?edit=l2"]}><TimeTracking /></MemoryRouter>);
    expect(await screen.findByRole("dialog", { name: "Edit time entry" })).toBeInTheDocument();
  });

  it("a link to an entry that is not there says so", async () => {
    render(<MemoryRouter initialEntries={["/time?edit=gone"]}><TimeTracking /></MemoryRouter>);
    expect(await screen.findByText("That time entry was not found, or you cannot see it.")).toBeInTheDocument();
  });

  it("changing the end updates the hours, changing the hours updates the end; a reason is needed and kept", async () => {
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const dialog = await openEdit(user);
    expect(within(dialog).getByLabelText("Hours")).toHaveValue(1);
    const end = within(dialog).getByLabelText("End time");
    await user.clear(end);
    await user.type(end, "11:30");
    expect(within(dialog).getByLabelText("Hours")).toHaveValue(2);
    expect(within(dialog).getByLabelText("Minutes")).toHaveValue(30);
    await user.clear(within(dialog).getByLabelText("Minutes"));
    await user.type(within(dialog).getByLabelText("Minutes"), "0");
    expect(within(dialog).getByLabelText("End time")).toHaveValue("11:00");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give a short reason");
    expect(mocks.update).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText("Reason for the change"), "Forgot to stop the timer");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const [id, patch, options] = mocks.update.mock.calls[0];
    expect(id).toBe("l1");
    expect(patch).toMatchObject({ duration_minutes: 120, end_time: local("11:00"), start_time: local("09:00"), user_id: "admin-1" });
    expect(options.base).toMatchObject({ id: "l1" });
    const history = options.computed.duration_edits({ duration_edits: [{ at: "earlier", from_minutes: 30, to_minutes: 60 }] });
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ by: "Asha", reason: "Forgot to stop the timer", from_minutes: 60, to_minutes: 120 });
    expect(history[1].changes).toEqual(expect.arrayContaining([{ field: "duration_minutes", from: 60, to: 120 }]));
  });

  it("a note change needs no reason", async () => {
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const dialog = await openEdit(user);
    await user.type(within(dialog).getByLabelText("Note"), "Logo files");
    expect(within(dialog).queryByLabelText("Reason for the change")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("l1", expect.objectContaining({ description: "Logo files", start_time: local("09:00") }), expect.anything()));
  });

  it("refuses 0 hours and a future date; above 12 hours asks Is this correct?", async () => {
    mocks.confirm.mockResolvedValue(false);
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const dialog = await openEdit(user);
    await user.clear(within(dialog).getByLabelText("Hours"));
    await user.type(within(dialog).getByLabelText("Hours"), "0");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter more than 0 minutes.");
    await user.clear(within(dialog).getByLabelText("Hours"));
    await user.type(within(dialog).getByLabelText("Hours"), "13");
    await user.type(within(dialog).getByLabelText("Reason for the change"), "Long shoot day");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Is this correct?" })));
    expect(mocks.update).not.toHaveBeenCalled();
    const date = within(dialog).getByLabelText("Date");
    await user.clear(date);
    await user.type(date, "2099-01-01");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The date cannot be in the future.");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("an admin can move the time to another staff member and task, with a reason", async () => {
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const dialog = await openEdit(user);
    const staff = within(dialog).getByRole("combobox", { name: "Staff member" });
    await user.click(staff);
    // Customers are never offered.
    expect(screen.queryByRole("option", { name: "Customer" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Sam" }));
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Beta · Beta site · Project task");
    await user.type(within(dialog).getByLabelText("Reason for the change"), "Sam did this one");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("l1", expect.objectContaining({ user_id: "staff-1", task_id: "t2" }), expect.anything()));
  });

  it("when someone else changed the same entry, says so and keeps what was typed", async () => {
    mocks.update.mockRejectedValue(Object.assign(new Error("This was changed by someone else. Your changes are kept: check them and save again."), { code: "changed_elsewhere" }));
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const dialog = await openEdit(user);
    await user.type(within(dialog).getByLabelText("Note"), "My note");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This was changed by someone else");
    expect(within(screen.getByRole("dialog", { name: "Edit time entry" })).getByLabelText("Note")).toHaveValue("My note");
  });

  it("shows Edited with the change on the row, and the history in the form", async () => {
    mocks.logs = [{ ...mocks.logs[0], duration_minutes: 120, duration_edits: [{ at: "2026-12-21T10:00:00Z", by: "Asha", from_minutes: 60, to_minutes: 120, reason: "Forgot to start the timer" }] }];
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    const row = (await screen.findByText("Fixed task")).closest("tr");
    expect(row).toHaveTextContent("Edited. Hours 1h → 2h: Forgot to start the timer");
    const dialog = await openEdit(user);
    expect(within(dialog).getByRole("region", { name: "Edit history" })).toHaveTextContent("Asha: Hours 1h → 2h: Forgot to start the timer");
  });

  it("is not offered for invoiced or running time; staff edit only their own and choose no staff member", async () => {
    mocks.logs = [{ ...mocks.logs[0], invoice_id: "inv-1" }, { ...runningFor(30) }];
    const view = render(<TimeTracking />, { wrapper: MemoryRouter });
    await screen.findByText("On invoice INV/2026-27/0007");
    expect(screen.queryByRole("button", { name: /^Edit time entry/ })).toBeNull();
    expect(screen.getAllByText("Stop the timer to edit it").length).toBeGreaterThan(0);
    view.unmount();
    mocks.user = { id: "staff-1", role: "user", full_name: "Sam" };
    mocks.logs = [{ ...DONE_LOGS[0], user_id: "staff-1" }, { ...DONE_LOGS[1], user_id: "admin-1" }];
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    // Staff only see their own entries, and can edit them.
    expect(await screen.findByRole("button", { name: "Edit time entry for Fixed task" })).toBeInTheDocument();
    expect(screen.queryByText("Project task")).toBeNull();
    const dialog = await openEdit(user);
    expect(within(dialog).queryByRole("combobox", { name: "Staff member" })).toBeNull();
  });
});

// A manual entry starts at 09:00 today; run these at midday, so it is never in the
// future (they failed when run between midnight and 10:00 in India).
function atMidday() {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T12:00:00+05:30") }); });
  afterEach(() => { vi.useRealTimers(); });
}

describe("Manual entry", () => {
  atMidday();
  it("an admin chooses who the time is for", async () => {
    mocks.create.mockResolvedValue({});
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Acme · Beta site · Fixed task");
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Staff member" }), "Sam");
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ task_id: "t1", user_id: "staff-1", duration_minutes: 60, is_billable: true })));
  });

  it("staff add time only for themselves", async () => {
    mocks.user = { id: "staff-1", role: "user", full_name: "Sam" };
    mocks.create.mockResolvedValue({});
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    expect(within(dialog).queryByRole("combobox", { name: "Staff member" })).toBeNull();
    expect(dialog).toHaveTextContent("This time is added for you.");
  });

  it("time for our own company starts as non-billable; the admin can still turn it on", async () => {
    mocks.clients = [{ ...CLIENTS[0], is_own_company: true }, CLIENTS[1]];
    mocks.create.mockResolvedValue({});
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Acme · Beta site · Fixed task");
    expect(within(dialog).getByRole("switch", { name: "Billable" })).not.toBeChecked();
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Beta · Beta site · Project task");
    expect(within(dialog).getByRole("switch", { name: "Billable" })).toBeChecked();
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Task" }), "Acme · Beta site · Fixed task");
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ task_id: "t1", is_billable: false })));
  });

  it("the timer for our own company starts as non-billable", async () => {
    mocks.clients = [{ ...CLIENTS[0], is_own_company: true }, CLIENTS[1]];
    mocks.logs = [];
    mocks.create.mockResolvedValue({ id: "new", start_time: new Date().toISOString(), task_id: "t1" });
    const user = userEvent.setup();
    render(<TimeTracking />, { wrapper: MemoryRouter });
    await chooseOption(user, await screen.findByRole("combobox"), "Acme · Beta site · Fixed task");
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ task_id: "t1", is_billable: false })));
  });
});
