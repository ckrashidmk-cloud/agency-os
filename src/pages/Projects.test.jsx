import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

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

describe("Projects after Client requests moved out", () => {
  it("admins see New Project, and a link to Client requests instead of the old box", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.lists = { JobRequest: [{ id: "j1", title: "Desk calendar", client_id: "c1", status: "submitted" }] };
    render(<MemoryRouter><Projects /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: /New Project/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Client requests" })).toHaveAttribute("href", "/client-requests");
    expect(screen.queryByText("Desk calendar")).not.toBeInTheDocument();
  });

  it("staff do not see New Project", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    render(<MemoryRouter><Projects /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "Client requests" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New Project/ })).not.toBeInTheDocument();
  });

  it("an old link /projects?request=<id> opens the request on Client requests", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    function Where() { const location = useLocation(); return <p>At {location.pathname}{location.search}</p>; }
    render(
      <MemoryRouter initialEntries={["/projects?request=j2"]}>
        <Routes>
          <Route path="/projects" element={<Projects />} />
          <Route path="/client-requests" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("At /client-requests?request=j2")).toBeInTheDocument();
  });
});
