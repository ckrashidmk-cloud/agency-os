import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const ACME = { id: "c1", company_name: "Acme" };
const BETA = { id: "c2", company_name: "Beta" };
const WEBSITE = { id: "p1", name: "Website", client_id: "c1" };
const BETA_ADS = { id: "p2", name: "Beta ads", client_id: "c2" };

const mocks = vi.hoisted(() => ({
  user: { id: "staff-1", role: "user", full_name: "Sam Staff" },
  clients: [],
  projects: [],
  create: vi.fn(),
}));

vi.mock("@/lib/dataClient", () => ({
  db: {
    entities: {
      Task: { filter: async () => ({ items: [] }), create: (...args) => mocks.create(...args), update: vi.fn() },
      SocialPost: { list: async () => [] },
      TimeLog: { filter: async () => ({ items: [] }), create: vi.fn(), update: vi.fn() },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
// The server only returns the clients and projects this user can access.
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    loaded: true,
    users: [],
    clients: mocks.clients,
    projects: mocks.projects,
    userMap: {},
    clientMap: Object.fromEntries(mocks.clients.map((c) => [c.id, c])),
    projectMap: Object.fromEntries(mocks.projects.map((p) => [p.id, p])),
  }),
}));

import MyDay from "./MyDay";

function renderMyDay() {
  return render(<MemoryRouter><MyDay /></MemoryRouter>);
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

describe("My Day quick add", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.user = { id: "staff-1", role: "user", full_name: "Sam Staff" };
    mocks.clients = [ACME, BETA];
    mocks.projects = [WEBSITE, BETA_ADS];
    mocks.create.mockReset();
    mocks.create.mockImplementation(async (data) => ({ id: "new", ...data }));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("requires a client", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "Call printer");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a client, or choose “Client not listed”.");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("saves the chosen client and project", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "Fix footer");
    await choose(user, "Client", "Acme");
    await choose(user, "Project", "Website");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ title: "Fix footer", assigned_to: "staff-1", client_id: "c1", project_id: "p1" });
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty("client_note");
  });

  it("only offers the chosen client's projects", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await choose(user, "Client", "Beta");
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("option", { name: "Beta ads" })).toBeInTheDocument();
    expect(within(list).queryByRole("option", { name: "Website" })).not.toBeInTheDocument();
  });

  it("takes the client from the project when only a project is chosen", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "Ad copy");
    await choose(user, "Project", "Beta ads");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ client_id: "c2", project_id: "p2" });
  });

  it("saves an unlisted client as a note with an empty client", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "Menu card");
    await choose(user, "Client", "Client not listed");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the client's name.");
    await user.type(screen.getByLabelText("Client name"), "Bright Bakery");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    const saved = mocks.create.mock.calls[0][0];
    expect(saved).toMatchObject({ title: "Menu card", client_id: "", client_note: "Bright Bakery" });
    expect(saved).not.toHaveProperty("project_id");
  });

  it("remembers the last client on this device", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "First");
    await choose(user, "Client", "Beta");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    unmount();
    renderMyDay();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Client" })).toHaveTextContent("Beta"));
  });

  it("ignores a remembered client the user can no longer access", async () => {
    window.localStorage.setItem("agency-os:quick-add-client:staff-1", "c-gone");
    renderMyDay();
    expect(screen.getByRole("combobox", { name: "Client" })).toHaveTextContent("Client (required)");
  });

  it("shows the error and keeps what was typed when saving fails", async () => {
    mocks.create.mockRejectedValue(new Error("You can only add tasks for clients you already work with."));
    const user = userEvent.setup();
    renderMyDay();
    await user.type(screen.getByLabelText("Task title"), "Menu card");
    await choose(user, "Client", "Client not listed");
    await user.type(screen.getByLabelText("Client name"), "Bright Bakery");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You can only add tasks for clients you already work with.");
    expect(screen.getByLabelText("Task title")).toHaveValue("Menu card");
    expect(screen.getByLabelText("Client name")).toHaveValue("Bright Bakery");
  });

  it("offers staff only the clients they can access", async () => {
    mocks.clients = [ACME];
    mocks.projects = [WEBSITE];
    const user = userEvent.setup();
    renderMyDay();
    await user.click(screen.getByRole("combobox", { name: "Client" }));
    const options = within(await screen.findByRole("listbox")).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Acme", "Client not listed"]);
  });
});
