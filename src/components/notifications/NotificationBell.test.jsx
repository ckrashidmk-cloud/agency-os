import React, { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  count: vi.fn(), list: vi.fn(), open: vi.fn(), markAll: vi.fn(), setRead: vi.fn(),
  tasks: [], posts: [],
}));
vi.mock("@/lib/notifications", async (original) => ({
  ...(await original()),
  notificationService: {
    unreadCount: (...args) => mocks.count(...args),
    list: (...args) => mocks.list(...args),
    open: (...args) => mocks.open(...args),
    markAllRead: (...args) => mocks.markAll(...args),
    setRead: (...args) => mocks.setRead(...args),
  },
}));
vi.mock("@/lib/dataClient", () => ({
  db: { entities: {
    Task: { filter: async () => ({ items: mocks.tasks }) },
    PortalPost: { list: async () => mocks.posts },
  } },
}));

import NotificationBell, { CHECK_EVERY_MS } from "./NotificationBell";

const STAFF = { id: "staff-1", role: "user" };
const ITEMS = [
  { id: "n2", title: "Task assigned to you: Logo", body: "", link: "/tasks?task=t1", updated_at: new Date().toISOString(), read_at: null, repeat_count: 1, available: true },
  { id: "n1", title: "Due date changed: Website", body: "Now due 2027-01-07.", link: "/tasks?task=t2", updated_at: new Date(Date.now() - 3 * 3600000).toISOString(), read_at: null, repeat_count: 3, available: true },
  { id: "n0", title: "Post assigned to you: Diwali", body: "", link: "/content-calendar?post=p1", updated_at: new Date(Date.now() - 86400000 * 2).toISOString(), read_at: "2026-12-26T10:00:00Z", repeat_count: 1, available: false },
];

function Where() {
  return <p data-testid="where">{useLocation().pathname}{useLocation().search}</p>;
}
// A page with an open form, to show that checks never reset it.
function PageWithForm() {
  const [text, setText] = useState("");
  return <label>Notes<input value={text} onChange={(event) => setText(event.target.value)} /></label>;
}
const renderBell = (user = STAFF) => render(
  <MemoryRouter initialEntries={["/"]}>
    <NotificationBell user={user} />
    <Routes><Route path="*" element={<><Where /><PageWithForm /></>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  mocks.count.mockReset().mockResolvedValue(2);
  mocks.list.mockReset().mockImplementation(async ({ unreadOnly } = {}) => (unreadOnly ? ITEMS.filter((item) => !item.read_at) : ITEMS));
  mocks.open.mockReset();
  mocks.markAll.mockReset().mockResolvedValue();
  mocks.setRead.mockReset().mockResolvedValue();
  mocks.tasks = [];
  mocks.posts = [];
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
afterEach(() => { vi.useRealTimers(); });

describe("the bell", () => {
  it("shows the unread count and lists the latest, newest first, with joined repeats", async () => {
    const user = userEvent.setup();
    renderBell();
    const bell = await screen.findByRole("button", { name: "Notifications, 2 unread" });
    await user.click(bell);
    const list = await screen.findByRole("list", { name: "Notification list" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Task assigned to you: Logo"),
      expect.stringContaining("changed 3 times"),
      expect.stringContaining("No longer available"),
    ]);
  });

  it("tapping one opens the record and marks it read", async () => {
    mocks.open.mockResolvedValue("/tasks?task=t1");
    const user = userEvent.setup();
    renderBell();
    await user.click(await screen.findByRole("button", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: "Unread: Task assigned to you: Logo" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/tasks?task=t1"));
    expect(mocks.open).toHaveBeenCalledWith("n2");
  });

  it("a record they can no longer see does not open, and says so", async () => {
    mocks.open.mockResolvedValue(null);
    const user = userEvent.setup();
    renderBell();
    await user.click(await screen.findByRole("button", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: "Post assigned to you: Diwali" }));
    expect(await screen.findByRole("status")).toHaveTextContent("You no longer have access to this.");
    expect(screen.getByTestId("where").textContent).toBe("/");
  });

  it("Unread only and Mark all as read", async () => {
    const user = userEvent.setup();
    renderBell();
    await user.click(await screen.findByRole("button", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: "Unread only" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Notification list" })).getAllByRole("listitem")).toHaveLength(2));
    expect(mocks.list).toHaveBeenLastCalledWith({ unreadOnly: true });
    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(mocks.markAll).toHaveBeenCalledWith("staff-1"));
    expect(await screen.findByText("No unread notifications.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
  });

  it("shows Due today and Overdue at the top, from live tasks in Indian time", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    mocks.tasks = [
      { id: "t1", title: "Late brochure", assigned_to: "staff-1", deadline: "2020-01-01", status: "in_progress" },
      { id: "t2", title: "Today's reel", assigned_to: "staff-1", deadline: today, status: "todo" },
      { id: "t3", title: "Done one", assigned_to: "staff-1", deadline: "2020-01-01", status: "done" },
    ];
    const user = userEvent.setup();
    renderBell();
    await user.click(await screen.findByRole("button", { name: /^Notifications/ }));
    expect(await screen.findByRole("region", { name: "Overdue" })).toHaveTextContent("Late brochure");
    expect(screen.getByRole("region", { name: "Due today" })).toHaveTextContent("Today's reel");
    expect(screen.queryByText("Done one")).toBeNull();
  });

  it("checks every 60 seconds, never while the tab is hidden, and again on coming back; an open form keeps its text", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderBell();
    await waitFor(() => expect(mocks.count).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Notes"), "Half typed");
    await act(async () => { vi.advanceTimersByTime(CHECK_EVERY_MS); });
    await waitFor(() => expect(mocks.count).toHaveBeenCalledTimes(2));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => { vi.advanceTimersByTime(CHECK_EVERY_MS * 3); });
    expect(mocks.count).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(mocks.count).toHaveBeenCalledTimes(3));
    expect(screen.getByLabelText("Notes")).toHaveValue("Half typed");
  });

  it("a failed check keeps the last count and tries again next time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderBell();
    await screen.findByRole("button", { name: "Notifications, 2 unread" });
    mocks.count.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { vi.advanceTimersByTime(CHECK_EVERY_MS); });
    expect(screen.getByRole("button", { name: "Notifications, 2 unread" })).toBeInTheDocument();
    mocks.count.mockResolvedValue(4);
    await act(async () => { vi.advanceTimersByTime(CHECK_EVERY_MS); });
    expect(await screen.findByRole("button", { name: "Notifications, 4 unread" })).toBeInTheDocument();
  });

  it("customers see their posts waiting for approval as due", async () => {
    mocks.posts = [{ id: "p1", title: "New year post", stage: "waiting", approval_deadline: "2020-01-01", client_decision: "" }, { id: "p2", title: "Approved one", stage: "approved", approval_deadline: "2020-01-01" }];
    const user = userEvent.setup();
    renderBell({ id: "cust-1", role: "customer" });
    await user.click(await screen.findByRole("button", { name: /^Notifications/ }));
    expect(await screen.findByRole("region", { name: "Overdue" })).toHaveTextContent("New year post");
    expect(screen.queryByText("Approved one")).toBeNull();
  });
});
