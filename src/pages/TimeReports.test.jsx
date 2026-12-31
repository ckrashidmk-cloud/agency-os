// The time and task tabs on Reports: filters, staff access, downloads, the client report.
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, loaded: [], user: { id: "admin-1", role: "admin" }, downloads: [], clipboard: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({ list: async () => { mocks.loaded.push(name); return mocks.lists[name] || []; } });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/hooks/useLookups", () => {
  const value = {
    loaded: true,
    users: [
      { id: "admin-1", full_name: "Rashid", role: "admin", status: "active", hourly_rate: 500 },
      { id: "staff-1", full_name: "Abhijith", role: "user", status: "active", hourly_rate: 400 },
    ],
    clients: [{ id: "dubai", company_name: "Dubai Gold" }, { id: "kochi", company_name: "Kochi Foods" }],
    projects: [],
  };
  return { useLookups: () => value };
});
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
// Charts need a real layout; the numbers behind them are tested in timeReports.test.js.
vi.mock("recharts", () => {
  const Box = ({ children }) => <div>{children}</div>;
  return { ResponsiveContainer: Box, BarChart: Box, Bar: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null, Legend: () => null };
});

import FinancialReports from "./FinancialReports";

const ist = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();
const PATH = "/financial-reports?report=time-client&period=custom&from=2026-12-22&to=2026-12-27";

function Where() { const location = useLocation(); return <output aria-label="address">{location.search}</output>; }
const renderPage = (path = PATH) => render(<MemoryRouter initialEntries={[path]}><FinancialReports /><Where /></MemoryRouter>);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.loaded = [];
  mocks.downloads = [];
  mocks.clipboard = [];
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.lists = {
    Task: [
      { id: "t1", title: "Gold poster", client_id: "dubai", assigned_to: "admin-1", status: "done", completed_at: ist("2026-12-24", "10:00") },
      { id: "t2", title: "Reel", client_id: "dubai", assigned_to: "staff-1", status: "todo" },
      { id: "t3", title: "Menu", client_id: "kochi", assigned_to: "staff-1", status: "todo" },
    ],
    TimeLog: [
      { id: "l1", task_id: "t1", user_id: "admin-1", date: "2026-12-22", start_time: ist("2026-12-22", "09:00"), end_time: ist("2026-12-22", "12:59"), duration_minutes: 239, is_billable: true, entry_method: "timer" },
      { id: "l2", task_id: "t2", user_id: "staff-1", date: "2026-12-23", start_time: ist("2026-12-23", "10:00"), end_time: ist("2026-12-23", "13:53"), duration_minutes: 233, is_billable: true, entry_method: "manual" },
      { id: "l3", task_id: "t3", user_id: "staff-1", date: "2026-12-24", start_time: ist("2026-12-24", "10:00"), end_time: ist("2026-12-24", "11:00"), duration_minutes: 60, is_billable: false },
      { id: "l4", task_id: "t3", user_id: "staff-1", date: "2026-12-26", start_time: ist("2026-12-26", "09:00") },
    ],
    Income: [{ id: "i1", client_id: "dubai", amount: 9000, date_received: "2026-12-24", currency: "INR" }],
    SocialPost: [{ id: "p1", client_id: "dubai", title: "Gold offer", published_at: ist("2026-12-24", "18:00") }],
  };
  URL.createObjectURL = vi.fn((blob) => { mocks.downloads.push(blob); return "blob:x"; });
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
});

describe("Time by client", () => {
  it("shows each client's hours, with running timers left out and counted", async () => {
    renderPage();
    const dubai = (await screen.findByText("Dubai Gold", { selector: "summary span" })).closest("details");
    expect(within(dubai).getByText("7h 52m")).toBeInTheDocument();
    expect(screen.getByText("Total").nextSibling).toHaveTextContent("8h 52m");
    expect(screen.getByText(/1 running timer is left out/)).toBeInTheDocument();
  });

  it("opens a client to its tasks, then each entry with person and how it was made", async () => {
    const user = userEvent.setup();
    renderPage();
    const dubai = (await screen.findByText("Dubai Gold", { selector: "summary span" })).closest("details");
    await user.click(within(dubai).getByText("Dubai Gold"));
    const reel = within(dubai).getByText("Reel", { selector: "summary span" }).closest("details");
    await user.click(within(reel).getByText("Reel"));
    expect(within(reel).getByText("10:00–13:53")).toBeInTheDocument();
    expect(within(reel).getByText("Abhijith")).toBeInTheDocument();
    expect(within(reel).getByText("Typed in")).toBeInTheDocument();
  });

  it("filters stay in the address when switching tabs", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Dubai Gold", { selector: "summary span" });
    await user.selectOptions(screen.getByLabelText("Client"), "dubai");
    await user.selectOptions(screen.getByLabelText("Staff"), "staff-1");
    await user.click(screen.getByRole("tab", { name: "Time by staff" }));
    expect(screen.getByLabelText("address").textContent).toMatch(/client=dubai/);
    expect(screen.getByLabelText("Client")).toHaveValue("dubai");
    expect(screen.getByLabelText("Staff")).toHaveValue("staff-1");
    const person = (await screen.findByText("Abhijith", { selector: "summary span" })).closest("details");
    expect(person.querySelector("summary")).toHaveTextContent("3h 53m");
  });

  it("downloads Excel and copies a WhatsApp summary", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Dubai Gold", { selector: "summary span" });
    await user.click(screen.getByRole("button", { name: "Export Excel" }));
    await waitFor(() => expect(mocks.downloads).toHaveLength(1));
    expect(mocks.downloads[0].type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    await user.click(screen.getByRole("button", { name: "Copy summary for WhatsApp" }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toContain("Dubai Gold: 7h 52m (2 tasks)"));
  });
});

describe("Worth it? (admins)", () => {
  it("fee, hours and real rate per hour for each client", async () => {
    renderPage("/financial-reports?report=worth-it&period=custom&from=2026-12-22&to=2026-12-27");
    const row = (await screen.findByText("Dubai Gold", { selector: "td span" })).closest("tr");
    expect(row).toHaveTextContent("₹9,000.00");
    expect(row).toHaveTextContent("7h 52m");
    // 9,000 for 7.8667 hours.
    expect(row).toHaveTextContent("₹1,144.07");
  });
});

describe("staff", () => {
  // The page opens on this month, and the test data is from December 2026: a fixed date.
  beforeEach(() => {
    mocks.user = { id: "staff-1", role: "user" };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T12:00:00+05:30"));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("see only the time and task tabs, load no money, and see only their own time", async () => {
    renderPage("/time-reports?report=profit");
    expect(await screen.findByText("Dubai Gold", { selector: "summary span" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Time by client", "Time by staff", "Tasks by client", "Daily and hourly"]);
    expect(mocks.loaded.sort()).toEqual(["Task", "TimeLog"]);
    // Rashid's 3h 59m on Dubai Gold is not theirs.
    const dubai = screen.getByText("Dubai Gold", { selector: "summary span" }).closest("details");
    expect(dubai.querySelector("summary")).toHaveTextContent("3h 53m");
    expect(screen.queryByText(/Rashid/)).toBeNull();
    expect(screen.queryByLabelText("Staff")).toBeNull();
    expect(screen.queryByRole("button", { name: "Client report" })).toBeNull();
  });

  it("their downloads hold no money and no one else", async () => {
    const user = userEvent.setup();
    renderPage("/time-reports");
    await screen.findByText("Dubai Gold", { selector: "summary span" });
    await user.click(screen.getByRole("button", { name: "Copy summary for WhatsApp" }));
    let copied = "";
    await waitFor(async () => { copied = await navigator.clipboard.readText(); expect(copied).toContain("Dubai Gold"); });
    expect(copied).not.toMatch(/₹|INR|rate|cost|profit|Rashid/i);
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    const csv = await mocks.downloads[0].text();
    expect(csv).not.toMatch(/₹|INR|rate|cost|profit|Rashid/i);
    expect(csv).toContain("Abhijith");
  });
});

describe("Tasks by client", () => {
  it("a finished date that was never saved says Not recorded", async () => {
    mocks.lists.Task.push({ id: "t9", title: "Old job", client_id: "kochi", status: "done", created_date: ist("2026-12-23", "09:00") });
    const user = userEvent.setup();
    renderPage("/financial-reports?report=tasks-client&period=custom&from=2026-12-22&to=2026-12-27");
    const kochi = (await screen.findByText("Kochi Foods", { selector: "summary span" })).closest("details");
    await user.click(within(kochi).getByText("Kochi Foods"));
    expect(within(kochi).getByText(/finished Not recorded/)).toBeInTheDocument();
  });
});

describe("the client report", () => {
  it("previews the month, hides a line, and keeps the choices when the window loses and regains focus", async () => {
    const user = userEvent.setup();
    renderPage("/financial-reports?report=time-client&client=dubai&period=custom&from=2026-12-01&to=2026-12-31");
    await user.click(await screen.findByRole("button", { name: "Client report" }));
    const dialog = await screen.findByRole("dialog", { name: "Client report" });
    expect(within(dialog).getByLabelText("Client")).toHaveValue("dubai");
    expect(within(dialog).getByText(/Gold offer/)).toBeInTheDocument();
    expect(within(dialog).getByText("Total hours: 7h 52m")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Abhijith|Rashid|₹/)).toBeNull();
    await user.click(within(dialog).getByRole("checkbox", { name: "Show Reel" }));
    expect(within(dialog).getByText("Total hours: 3h 59m")).toBeInTheDocument();
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    expect(within(dialog).getByRole("checkbox", { name: "Show Reel" })).not.toBeChecked();
    expect(within(dialog).getByText("Total hours: 3h 59m")).toBeInTheDocument();
  });
});
