import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

const LOGS = [
  { id: "l1", task_id: "t1", user_id: "admin-1", date: "2026-12-20", duration_minutes: 60, end_time: "x" },
  { id: "l2", task_id: "t2", user_id: "admin-1", date: "2026-12-20", duration_minutes: 30, end_time: "x" },
];
const TASKS = [
  // The task's own client wins over its project's.
  { id: "t1", title: "Fixed task", client_id: "c1", project_id: "p2", assigned_to: "admin-1" },
  { id: "t2", title: "Project task", client_id: "", project_id: "p2", assigned_to: "admin-1" },
];
const CLIENTS = [{ id: "c1", company_name: "Acme" }, { id: "c2", company_name: "Beta" }];
const PROJECTS = [{ id: "p2", name: "Beta site", client_id: "c2" }];

vi.mock("@/lib/dataClient", () => ({
  db: { entities: { TimeLog: { list: async () => LOGS }, Task: { list: async () => TASKS } } },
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

describe("time entry client", () => {
  it("comes from the task first, then from its project", async () => {
    render(<TimeTracking />);
    const fixedRow = (await screen.findByText("Fixed task")).closest("tr");
    expect(within(fixedRow).getByText("Acme · Beta site")).toBeInTheDocument();
    const projectRow = screen.getByText("Project task").closest("tr");
    expect(within(projectRow).getByText("Beta · Beta site")).toBeInTheDocument();
  });
});
