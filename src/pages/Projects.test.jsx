import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  lists: {},
}));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => mocks.lists[name] || [],
    filter: async () => ({ items: [] }),
    create: async (data) => ({ id: "new", ...data }),
    update: async (id, patch) => ({ id, ...patch }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [{ id: "c1", name: "Acme" }], projects: [], userMap: {}, clientMap: {}, projectMap: {}, loaded: true }),
}));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, isModuleEnabled: () => true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/projects/ProjectDialog", () => ({ default: () => null }));

import Projects from "./Projects";

// A customer job whose quote was accepted, so it is ready to become a project.
const ACCEPTED_JOB = { id: "j1", title: "Desk calendar", client_id: "c1", status: "quoted", quote_decision: "accepted", quote_amount: 45000, currency: "INR" };

describe("creating projects is admin-only", () => {
  beforeEach(() => {
    mocks.lists = { JobRequest: [ACCEPTED_JOB] };
  });

  it("admins see New Project and Create project", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    render(<MemoryRouter><Projects /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: "Create project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New Project/ })).toBeInTheDocument();
  });

  it("staff see neither, and still see the request", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    render(<MemoryRouter><Projects /></MemoryRouter>);
    expect(await screen.findByText("Desk calendar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New Project/ })).not.toBeInTheDocument();
  });
});
