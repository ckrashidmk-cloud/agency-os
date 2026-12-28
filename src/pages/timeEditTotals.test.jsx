// After a time entry is edited (hours, task or staff member), the Dashboard,
// Reports and project costs use the new values. Our own company's hours are left
// out of Unbilled hours.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin", full_name: "Asha" } }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => mocks.lists[name] || [],
    filter: async () => ({ items: [] }),
    aggregate: async () => ({ rows: [] }),
    update: async (id, patch) => ({ id, ...patch }),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({ staffInvitationService: { list: async () => [], listMembers: async () => [] } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
const USERS = [{ id: "anu", full_name: "Anu", hourly_rate_override: 500 }, { id: "sam", full_name: "Sam", hourly_rate_override: 800 }];
const CLIENTS = [{ id: "kochi", company_name: "Kochi Foods" }, { id: "pumpk", company_name: "Pumpk", is_own_company: true }];
const PROJECTS = [{ id: "web", name: "Website", client_id: "kochi", status: "active", budget: 100000 }, { id: "brand", name: "Our brand", client_id: "pumpk", status: "active", budget: 0 }];
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: USERS, clients: CLIENTS, projects: PROJECTS, services: [], loaded: true,
    userMap: Object.fromEntries(USERS.map((u) => [u.id, u])),
    clientMap: Object.fromEntries(CLIENTS.map((c) => [c.id, c])),
    projectMap: Object.fromEntries(PROJECTS.map((p) => [p.id, p])),
  }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/projects/ProjectDialog", () => ({ default: () => null }));
vi.mock("@/components/projects/CustomerRequestsPanel", () => ({ default: () => null }));

import Dashboard from "./Dashboard";
import Projects from "./Projects";
import { clientProfit, periodRange, reportInputs, staffTime } from "@/lib/reports";
import { entryChanges, entryForm, entryPatch, keepUnchangedTimes, withHoursChanged } from "@/lib/timeEntry";

vi.setConfig({ testTimeout: 30000 });

const TASKS = [
  { id: "t-web", title: "Home page", project_id: "web", assigned_to: "anu" },
  { id: "t-brand", title: "Our reel", project_id: "brand", assigned_to: "anu" },
];
const local = (time) => new Date(`2026-12-10T${time}:00`).toISOString();
// Anu, 1 hour on the Kochi Foods website; billable.
const ORIGINAL = { id: "l1", task_id: "t-web", user_id: "anu", date: "2026-12-10", start_time: local("09:00"), end_time: local("10:00"), duration_minutes: 60, is_billable: true };
// The edit as the form saves it: 3 hours, and it was Sam's time.
const edited = () => {
  const form = withHoursChanged({ ...entryForm(ORIGINAL), hours: "3", minutes: "0", user_id: "sam" });
  const patch = keepUnchangedTimes(ORIGINAL, entryPatch(form));
  expect(entryChanges(ORIGINAL, patch).map((change) => change.field)).toEqual(["user_id", "end_time", "duration_minutes"]);
  return { ...ORIGINAL, ...patch };
};
// Our own company's time: billable by mistake (an old entry). It stays as it is.
const OWN = { id: "own", task_id: "t-brand", user_id: "anu", date: "2026-12-11", start_time: local("09:00"), end_time: local("11:00"), duration_minutes: 120, is_billable: true };

const december = periodRange("month", { today: "2026-12-28" });
const inputs = (logs) => reportInputs({ timeLogs: logs, tasks: TASKS, users: USERS, clients: CLIENTS, projects: PROJECTS });
const renderPage = (Page) => render(<MemoryRouter><Page /></MemoryRouter>);
const cardText = async (label) => (await screen.findAllByText(label))[0].closest("div.rounded-xl").textContent;

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.lists = { Task: TASKS, Project: PROJECTS, Invoice: [], Income: [], Expense: [], SocialPost: [] };
});

describe("Reports after an edit", () => {
  it("staff time moves from Anu 1h to Sam 3h", () => {
    const before = staffTime(inputs([ORIGINAL]), december);
    expect(before.sections[0].rows.map((row) => [row.person, row.total.value])).toEqual([["Anu", 1]]);
    const after = staffTime(inputs([edited()]), december);
    expect(after.sections[0].rows.map((row) => [row.person, row.total.value])).toEqual([["Sam", 3]]);
  });

  it("client profit's staff cost follows the new hours and person (₹500 → ₹2,400)", () => {
    const staffCost = (report) => report.sections[0].rows.find((row) => row.client === "Kochi Foods").staff.value;
    expect(staffCost(clientProfit(inputs([ORIGINAL]), december))).toBe(500);
    expect(staffCost(clientProfit(inputs([edited()]), december))).toBe(2400);
  });

  it("moving the time to another task moves it to that task's client", () => {
    const moved = { ...ORIGINAL, task_id: "t-brand" };
    const pairs = (logs) => staffTime(inputs(logs), december).sections[1].rows.map((row) => [row.client, row.total.value]);
    expect(pairs([ORIGINAL])).toEqual([["Kochi Foods", 1]]);
    expect(pairs([moved])).toEqual([["Pumpk", 1]]);
  });
});

describe("Dashboard after an edit", () => {
  it("Unbilled hours goes from 1h to 3h; our own company's 2h is never counted", async () => {
    mocks.lists.TimeLog = [ORIGINAL, OWN];
    const first = renderPage(Dashboard);
    await vi.waitFor(async () => expect(await cardText("Unbilled hours")).toContain("1h"), { timeout: 8000 });
    expect(await cardText("Unbilled hours")).not.toContain("3h");
    first.unmount();
    mocks.lists.TimeLog = [edited(), OWN];
    renderPage(Dashboard);
    await vi.waitFor(async () => expect(await cardText("Unbilled hours")).toContain("3h"), { timeout: 8000 });
    // The old own-company entry is unchanged: still saved as billable.
    expect(OWN.is_billable).toBe(true);
  });
});

describe("Project costs after an edit", () => {
  it("the Website's labor cost goes from ₹500 to ₹2,400", async () => {
    mocks.lists.TimeLog = [ORIGINAL];
    const first = renderPage(Projects);
    await vi.waitFor(async () => expect((await screen.findAllByText("Labor Cost"))[0].closest("div")).toHaveTextContent("500"), { timeout: 8000 });
    first.unmount();
    mocks.lists.TimeLog = [edited()];
    renderPage(Projects);
    await vi.waitFor(async () => expect((await screen.findAllByText("Labor Cost"))[0].closest("div")).toHaveTextContent("2,400"), { timeout: 8000 });
  });
});
