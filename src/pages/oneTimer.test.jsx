// One running timer per person: the Switch question, another device, a double click,
// a lost connection, overlapping time, the timer bar and "Working now".
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const TASKS = [
  { id: "t1", title: "Dubai visiting card", client_id: "c1", assigned_to: "staff-1" },
  { id: "t2", title: "Logo", client_id: "c1", assigned_to: "staff-1" },
];
const mocks = vi.hoisted(() => ({
  logs: [], user: null, rpc: vi.fn(), create: vi.fn(), update: vi.fn(), filter: vi.fn(), running: [],
}));
vi.mock("@/lib/supabaseClient", async (importOriginal) => ({
  ...(await importOriginal()),
  requireSupabase: () => ({
    rpc: (...args) => mocks.rpc(...args),
    // Every running timer, for "Working now".
    from: () => { const q = { select: () => q, eq: () => q, is: async () => ({ data: mocks.running.map((log) => ({ record_id: log.id, payload: log })), error: null }) }; return q; },
  }),
}));
vi.mock("@/lib/dataClient", () => ({
  db: {
    entities: {
      TimeLog: {
        list: async () => mocks.logs,
        filter: (...args) => mocks.filter(...args),
        create: (...args) => mocks.create(...args),
        update: (...args) => mocks.update(...args),
        delete: async () => {},
      },
      Task: { list: async () => TASKS, get: async (id) => TASKS.find((task) => task.id === id) || null },
      Invoice: { list: async () => [] },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: [{ id: "staff-1", full_name: "Abhijith", role: "user" }, { id: "admin-1", full_name: "Rashid", role: "admin" }],
    clients: [{ id: "c1", company_name: "Dubai Gold" }], projects: [],
    userMap: { "staff-1": { id: "staff-1", full_name: "Abhijith" }, "admin-1": { id: "admin-1", full_name: "Rashid" } },
    clientMap: { c1: { id: "c1", company_name: "Dubai Gold" } }, projectMap: {},
  }),
}));
vi.mock("@/components/ConfirmDialog", () => ({ confirmAction: async () => true }));

import TimeTracking from "./TimeTracking";
import RunningTimerBar from "@/components/time/RunningTimerBar";
import WorkingNow from "@/components/staff/WorkingNow";

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const running = (over = {}) => ({ id: "run-a", task_id: "t1", user_id: "staff-1", date: "2026-12-29", is_billable: true, start_time: ago(80), ...over });
const ok = (data) => ({ data, error: null });
const fails = (error) => ({ data: null, error });

beforeEach(() => {
  mocks.user = { id: "staff-1", role: "user", full_name: "Abhijith" };
  mocks.logs = [];
  mocks.running = [];
  mocks.rpc.mockReset();
  mocks.create.mockReset();
  mocks.update.mockReset();
  mocks.filter.mockReset();
  mocks.filter.mockImplementation(async () => ({ items: mocks.logs }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });

const chooseTask = async (user, name) => {
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: new RegExp(name) }));
};
const renderPage = () => render(<TimeTracking />, { wrapper: MemoryRouter });

describe("Switch task", () => {
  it("Start while a timer runs asks 'Stop it and start…?'; Switch does both in one step", async () => {
    mocks.logs = [running()];
    const started = running({ id: "run-b", task_id: "t2", start_time: new Date().toISOString() });
    mocks.rpc.mockResolvedValue(ok({ stopped: { ...running(), end_time: started.start_time }, started, overlaps: [] }));
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("Switch to another task")).toBeInTheDocument();
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    const ask = await screen.findByRole("dialog", { name: "Switch task?" });
    expect(ask).toHaveTextContent("You are working on Dubai visiting card (1h 20m). Stop it and start Logo?");
    mocks.logs = [{ ...running(), end_time: started.start_time }, started];
    await user.click(within(ask).getByRole("button", { name: "Switch" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("switch_timer", { stop_log_id: "run-a", details: { task_id: "t2", is_billable: true, description: "" }, real_end: null, note: null }));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("Cancel changes nothing; a double click on Switch switches once", async () => {
    mocks.logs = [running()];
    let finish;
    mocks.rpc.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Switch to another task");
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Switch task?" })).getByRole("button", { name: "Cancel" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    const button = within(await screen.findByRole("dialog", { name: "Switch task?" })).getByRole("button", { name: "Switch" });
    await user.dblClick(button);
    await act(async () => { finish(ok({ stopped: running(), started: running({ id: "run-b", task_id: "t2" }), overlaps: [] })); });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("a timer that ran 8 hours asks for the real stop time first, then switches in one step", async () => {
    mocks.logs = [running({ start_time: ago(9 * 60) })];
    mocks.rpc.mockResolvedValue(ok({ stopped: running(), started: running({ id: "run-b", task_id: "t2" }), overlaps: [] }));
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Switch to another task");
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Switch task?" })).getByRole("button", { name: "Switch" }));
    const real = await screen.findByRole("dialog", { name: "Enter the real time" });
    await user.click(within(real).getByRole("radio", { name: "Hours worked" }));
    await user.type(within(real).getByLabelText("Hours"), "6");
    await user.click(within(real).getByRole("button", { name: "Stop and switch" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("switch_timer", expect.objectContaining({ stop_log_id: "run-a", real_end: expect.any(String), note: expect.stringMatching(/^The timer ran 9h/) })));
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("lost connection during Switch: says so, and never claims what runs", async () => {
    mocks.logs = [running()];
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Switch to another task");
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    mocks.rpc.mockRejectedValue(new TypeError("Failed to fetch"));
    mocks.filter.mockRejectedValue(new TypeError("Failed to fetch"));
    await user.click(within(await screen.findByRole("dialog", { name: "Switch task?" })).getByRole("button", { name: "Switch" }));
    expect(await screen.findByText(/Could not switch: the connection seems to be lost\. Your timer on Dubai visiting card was not changed by this page/)).toBeInTheDocument();
    // The timer on screen is still the one that ran.
    expect(screen.getByText(/Currently tracking/)).toBeInTheDocument();
  });

  it("if the switch went through but the answer was lost, it shows the new timer with no error", async () => {
    mocks.logs = [running()];
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Switch to another task");
    await chooseTask(user, "Logo");
    await user.click(screen.getByRole("button", { name: "Start" }));
    mocks.rpc.mockRejectedValue(new TypeError("Failed to fetch"));
    mocks.logs = [{ ...running(), end_time: new Date().toISOString() }, running({ id: "run-b", task_id: "t2", start_time: new Date().toISOString() })];
    await user.click(within(await screen.findByRole("dialog", { name: "Switch task?" })).getByRole("button", { name: "Switch" }));
    await waitFor(() => expect(screen.getByText(/Dubai Gold · No project · Logo/)).toBeInTheDocument());
    expect(screen.queryByText(/Could not switch/)).toBeNull();
  });
});

describe("another device", () => {
  it("Start refused because a timer already runs elsewhere shows that timer with the Switch question", async () => {
    mocks.logs = [];
    const user = userEvent.setup();
    renderPage();
    await chooseTask(user, "Logo");
    mocks.logs = [running()]; // started on the phone meanwhile
    mocks.rpc.mockResolvedValue(fails({ code: "23505", hint: "timer_running", details: "running:run-a", message: "You already have a timer running since 10:00 on Dubai visiting card." }));
    await user.click(screen.getByRole("button", { name: "Start Timer" }));
    const ask = await screen.findByRole("dialog", { name: "Switch task?" });
    expect(ask).toHaveTextContent("You are working on Dubai visiting card");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("coming back to the page shows a timer started or stopped on another device", async () => {
    renderPage();
    await screen.findByText("Select a task to start tracking");
    mocks.logs = [running()];
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(await screen.findByText("Currently tracking")).toBeInTheDocument();
    mocks.logs = [];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByText("Currently tracking")).toBeNull());
  });
});

describe("stopping", () => {
  it("is never refused; a stop that overlaps an old entry is saved and says 'Please check it', with Edit", async () => {
    mocks.logs = [running()];
    mocks.rpc.mockResolvedValue(ok({ stopped: { ...running(), end_time: new Date().toISOString() }, overlaps: [{ id: "old-1", text: "This overlaps Logo, 10:00 to 11:00. Please check it." }] }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Stop Timer" }));
    const warning = (await screen.findByText("This overlaps Logo, 10:00 to 11:00. Please check it.")).closest("p");
    expect(within(warning).getByRole("link", { name: "Edit" })).toHaveAttribute("href", "/time?edit=old-1");
    expect(mocks.rpc).toHaveBeenCalledWith("stop_timer", { log_id: "run-a", real_end: null, note: null, reason: null });
  });
});

describe("Manual Entry and Edit", () => {
  const day = "2026-12-24";
  const at = (time) => new Date(`${day}T${time}:00`).toISOString();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T18:00:00`) });
    mocks.logs = [{ id: "e1", task_id: "t1", user_id: "staff-1", date: day, start_time: at("10:00"), end_time: at("12:00"), duration_minutes: 120 }];
  });
  afterEach(() => vi.useRealTimers());

  it("refuses a time that overlaps another entry, saying which one", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    await user.click(within(dialog).getByRole("combobox", { name: "Task" }));
    await user.click(await screen.findByRole("option", { name: /Logo/ }));
    const start = within(dialog).getByLabelText("Start time");
    await user.clear(start); await user.type(start, "11:00");
    const end = within(dialog).getByLabelText("End time");
    await user.clear(end); await user.type(end, "11:30");
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/^You already have \d\d:\d\d to \d\d:\d\d on Dubai visiting card\.$/);
    expect(mocks.create).not.toHaveBeenCalled();
    // Starting in the minute it ends is fine.
    await user.clear(start); await user.type(start, "12:00");
    await user.clear(end); await user.type(end, "12:30");
    mocks.create.mockResolvedValue({});
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  });

  it("the database's refusal is shown as it says it", async () => {
    mocks.logs = [];
    mocks.create.mockRejectedValue({ code: "23P01", hint: "time_overlap", details: "overlap:x", message: "You already have 10:00 to 12:00 on Dubai visiting card." });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Manual Entry" }));
    const dialog = await screen.findByRole("dialog", { name: "Add time" });
    await user.click(within(dialog).getByRole("combobox", { name: "Task" }));
    await user.click(await screen.findByRole("option", { name: /Logo/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add time" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("You already have 10:00 to 12:00 on Dubai visiting card.");
    expect(screen.getByRole("dialog", { name: "Add time" })).toBeInTheDocument();
  });

  it("editing only the note of an old overlapping entry still saves", async () => {
    mocks.logs.push({ id: "e2", task_id: "t2", user_id: "staff-1", date: day, start_time: at("11:00"), end_time: at("13:00"), duration_minutes: 120 });
    mocks.update.mockResolvedValue({});
    const user = userEvent.setup();
    renderPage();
    const row = (await screen.findAllByText("Logo")).map((node) => node.closest("tr, li")).find(Boolean);
    await user.click(within(row).getByRole("button", { name: /Edit/ }));
    const dialog = await screen.findByRole("dialog", { name: "Edit time entry" });
    await user.type(within(dialog).getByLabelText("Note"), "Client call");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("e2", expect.objectContaining({ description: "Client call" }), expect.anything()));
  });
});

describe("an old entry with only a date and hours", () => {
  const day = "2026-12-24";
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T18:00:00`) });
    mocks.logs = [{ id: "old", task_id: "t1", user_id: "staff-1", date: day, duration_minutes: 90, is_billable: true }];
    mocks.update.mockResolvedValue({});
  });
  afterEach(() => vi.useRealTimers());
  const openEdit = async (user) => {
    renderPage();
    const row = (await screen.findAllByText("Dubai visiting card")).map((node) => node.closest("tr, li")).find(Boolean);
    await user.click(within(row).getByRole("button", { name: /Edit/ }));
    return screen.findByRole("dialog", { name: "Edit time entry" });
  };

  it("changing only the note, task or billable keeps the start empty and the hours the same", async () => {
    const user = userEvent.setup();
    const dialog = await openEdit(user);
    expect(dialog).toHaveTextContent("Start time not recorded.");
    await user.type(within(dialog).getByLabelText("Note"), "Client call");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const [, saved] = mocks.update.mock.calls[0];
    expect(saved.description).toBe("Client call");
    expect(saved.start_time).toBeUndefined();
    expect(saved.end_time).toBeUndefined();
    expect(saved.duration_minutes).toBe(90);
    expect(saved.date).toBe(day);
  });

  it("changing the hours saves real start and end times (and they are checked)", async () => {
    const user = userEvent.setup();
    const dialog = await openEdit(user);
    const hours = within(dialog).getByLabelText("Hours");
    await user.clear(hours);
    await user.type(hours, "2");
    expect(within(dialog).queryByText("Start time not recorded.")).toBeNull();
    await user.type(within(dialog).getByLabelText("Reason for the change"), "Worked longer");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const [, saved] = mocks.update.mock.calls[0];
    expect(saved.start_time).toMatch(/T/);
    expect(saved.end_time).toMatch(/T/);
    expect(saved.duration_minutes).toBe(150);
  });
});

describe("the timer bar", () => {
  it("shows the task, the time and Stop, and Stop works", async () => {
    mocks.logs = [running()];
    mocks.rpc.mockResolvedValue(ok({ stopped: { ...running(), end_time: new Date().toISOString() }, overlaps: [] }));
    const user = userEvent.setup();
    render(<RunningTimerBar user={mocks.user} />, { wrapper: MemoryRouter });
    const bar = await screen.findByRole("status", { name: "Your running timer" });
    await waitFor(() => expect(bar).toHaveTextContent("Dubai visiting card"));
    expect(bar).toHaveTextContent("1h 20m");
    mocks.logs = [];
    await user.click(within(bar).getByRole("button", { name: "Stop the timer on Dubai visiting card" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("stop_timer", expect.objectContaining({ log_id: "run-a" })));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Your running timer" })).toBeNull());
  });

  it("customers never see it, and nothing is read for them", async () => {
    mocks.logs = [running({ user_id: "cust-1" })];
    render(<RunningTimerBar user={{ id: "cust-1", role: "customer" }} />, { wrapper: MemoryRouter });
    await act(async () => {});
    expect(screen.queryByRole("status", { name: "Your running timer" })).toBeNull();
    expect(mocks.filter).not.toHaveBeenCalled();
  });
});

describe("Working now (admins)", () => {
  const people = [{ id: "staff-1", full_name: "Abhijith" }, { id: "staff-2", full_name: "Ravi" }];

  it("shows who works on what, or 'Not working on a task'", async () => {
    mocks.running = [running()];
    render(<WorkingNow people={people} />);
    const abhi = (await screen.findByText("Abhijith")).closest("li");
    await waitFor(() => expect(abhi).toHaveTextContent("Working on Dubai visiting card · 1h 20m"));
    expect(screen.getByText("Ravi").closest("li")).toHaveTextContent("Not working on a task");
    expect(within(abhi).queryByRole("button", { name: "Stop timer" })).toBeNull();
  });

  it("a forgotten timer can be stopped by an admin, only with a reason", async () => {
    mocks.running = [running({ start_time: ago(10 * 60) })];
    mocks.rpc.mockResolvedValue(ok({ stopped: running(), overlaps: [] }));
    const user = userEvent.setup();
    render(<WorkingNow people={people} />);
    const abhi = (await screen.findByText("Abhijith")).closest("li");
    await user.click(await within(abhi).findByRole("button", { name: "Stop timer" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stop timer" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give a reason for stopping this timer.");
    expect(mocks.rpc).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText("Reason"), "Left running overnight");
    await user.click(within(dialog).getByRole("button", { name: "Stop timer" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("stop_timer", { log_id: "run-a", real_end: null, note: null, reason: "Left running overnight" }));
  });
});
