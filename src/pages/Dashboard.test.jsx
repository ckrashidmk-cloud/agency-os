import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ lists: {}, user: { id: "admin-1", role: "admin" } }));
const ok = (value) => () => Promise.resolve(value);
const fail = () => Promise.reject(new Error("network down"));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({ list: () => (mocks.lists[name] || ok([]))() });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/staffInvitationService", () => ({
  staffInvitationService: { list: () => (mocks.lists.Invitations || ok([]))() },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }),
}));

import Dashboard from "./Dashboard";

const renderDashboard = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);
const attention = async () => within((await screen.findByRole("heading", { name: "Needs attention" })).closest("section"));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.lists = {};
  mocks.user = { id: "admin-1", role: "admin" };
});

describe("Dashboard: Needs attention", () => {
  it("shows one line, All caught up, when there is nothing to do", async () => {
    renderDashboard();
    const section = await attention();
    expect(await section.findByText("All caught up")).toBeInTheDocument();
    expect(section.queryAllByRole("link")).toHaveLength(0);
  });

  it("admins see every count, each linking to the filtered page", async () => {
    mocks.lists = {
      Task: ok([
        { id: "t1", assigned_to: "staff-1", deadline: "2020-01-01", status: "todo", client_id: "c1" },
        { id: "t2", assigned_to: "staff-2", status: "todo" },
      ]),
      SocialPost: ok([{ id: "s1", status: "client_approval" }]),
      TimeLog: ok([{ id: "l1", user_id: "staff-1", start_time: new Date(Date.now() - 5 * 3600000).toISOString() }]),
      Invitations: ok([{ id: "i1", status: "expired" }]),
    };
    renderDashboard();
    const section = await attention();
    expect(await section.findByRole("link", { name: /1 overdue task/ })).toHaveAttribute("href", "/tasks?filter=overdue");
    expect(section.getByRole("link", { name: /1 task needs a client/ })).toHaveAttribute("href", "/tasks?filter=needs_client");
    expect(section.getByRole("link", { name: /1 post waiting for approval/ })).toHaveAttribute("href", "/content-calendar?stage=approval");
    expect(section.getByRole("link", { name: /1 timer running over 4 hours/ })).toHaveAttribute("href", "/time?running=long");
    expect(section.getByRole("link", { name: /1 staff invitation has expired/ })).toHaveAttribute("href", "/staff?invitations=expired");
    expect(section.queryByText("All caught up")).not.toBeInTheDocument();
  });

  it("staff see only their own work", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    mocks.lists = {
      Task: ok([
        { id: "t1", assigned_to: "staff-1", deadline: "2020-01-01", status: "todo", client_id: "c1" },
        { id: "t2", assigned_to: "staff-2", deadline: "2020-01-01", status: "todo", client_id: "c1" },
      ]),
      SocialPost: ok([{ id: "s1", status: "client_approval", assigned_to: "staff-2" }]),
    };
    renderDashboard();
    const section = await attention();
    expect(await section.findByRole("link", { name: /1 overdue task/ })).toHaveAttribute("href", "/tasks?filter=overdue&assignee=me");
    expect(section.queryByText(/post waiting/)).not.toBeInTheDocument();
    expect(section.queryByText(/invitation/)).not.toBeInTheDocument();
  });

  it("does not say All caught up when a check could not run", async () => {
    mocks.lists = { SocialPost: fail };
    renderDashboard();
    const section = await attention();
    expect(await section.findByText(/Couldn’t check posts waiting for approval/)).toBeInTheDocument();
    expect(section.queryByText("All caught up")).not.toBeInTheDocument();
  });

  it("empty boxes shrink to one line", async () => {
    renderDashboard();
    expect(await screen.findByText("No overdue tasks")).toBeInTheDocument();
    const box = screen.getByRole("heading", { name: "Overdue Tasks" }).parentElement;
    expect(box).toHaveClass("py-3");
    expect(box).toHaveTextContent("Overdue TasksNo overdue tasks");
  });
});
