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
  tasks: [],
  logs: [],
  taskUpdate: vi.fn(),
  logUpdate: vi.fn(),
  logCreate: vi.fn(),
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
      Task: { filter: async () => ({ items: mocks.tasks }), create: (...args) => mocks.create(...args), update: (...args) => mocks.taskUpdate(...args) },
      SocialPost: { list: async () => [] },
      TimeLog: { filter: async () => ({ items: mocks.logs }), create: (...args) => mocks.logCreate(...args), update: (...args) => mocks.logUpdate(...args) },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
// Lead follow-ups have their own tests (MyLeadFollowUps.test.jsx).
vi.mock("@/components/leads/MyLeadFollowUps", () => ({ default: () => null }));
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
    mocks.tasks = [];
    mocks.logs = [];
    mocks.create.mockImplementation(async (data) => ({ id: "new", ...data }));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("?quickadd=1&client= focuses quick add with that client chosen", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/my-day?quickadd=1&client=c2"]}><MyDay /></MemoryRouter>);
    await waitFor(() => expect(screen.getByLabelText("Task title")).toHaveFocus());
    expect(screen.getByRole("combobox", { name: "Client" })).toHaveTextContent("Beta");
    await user.keyboard("Send proofs");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ title: "Send proofs", client_id: "c2" });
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

describe("My Day timer and status errors", () => {
  const TASK = { id: "t1", title: "Write captions", status: "todo", priority: "medium", deadline: "" };
  const running = (minutes) => ({ id: "run", task_id: "t1", user_id: "staff-1", date: "2026-12-23", start_time: new Date(Date.now() - minutes * 60000).toISOString() });

  beforeEach(() => {
    mocks.user = { id: "staff-1", role: "user", full_name: "Sam Staff" };
    mocks.clients = [];
    mocks.projects = [];
    mocks.tasks = [TASK];
    mocks.logs = [];
    mocks.taskUpdate.mockReset();
    mocks.logUpdate.mockReset();
    mocks.logCreate.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("keeps the timer on screen and explains when stopping fails", async () => {
    mocks.logs = [running(30)];
    mocks.logUpdate.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByRole("button", { name: "Stop Timer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not stop the timer. It is still running, so try again. (Network down)");
    expect(screen.getByText("Timer Running")).toBeInTheDocument();
  });

  it("stopping a timer that ran 9 hours asks for the real hours before saving", async () => {
    mocks.logs = [running(9 * 60)];
    mocks.logUpdate.mockResolvedValue({});
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByRole("button", { name: "Stop Timer" }));
    expect(await screen.findByRole("dialog", { name: "Enter the real time" })).toBeInTheDocument();
    expect(mocks.logUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "Hours worked" }));
    await user.type(screen.getByLabelText("Hours"), "7");
    await user.type(screen.getByLabelText("Minutes"), "30");
    await user.click(screen.getByRole("button", { name: "Stop timer" }));
    await waitFor(() => expect(mocks.logUpdate).toHaveBeenCalledWith("run", expect.objectContaining({ duration_minutes: 450 }), expect.anything()));
  });

  it("Start on another task while a timer runs asks to switch, instead of being disabled", async () => {
    mocks.tasks = [TASK, { ...TASK, id: "t2", title: "Second job" }];
    mocks.logs = [running(80)];
    const user = userEvent.setup();
    renderMyDay();
    const row = (await screen.findByText("Second job")).closest("li, div[class*='border']");
    const start = within(row).getByRole("button", { name: "Start" });
    expect(start).toBeEnabled();
    await user.click(start);
    const ask = await screen.findByRole("dialog", { name: "Switch task?" });
    expect(ask).toHaveTextContent(`You are working on ${TASK.title} (1h 20m). Stop it and start Second job?`);
    expect(within(ask).getByRole("button", { name: "Switch" })).toBeInTheDocument();
    expect(mocks.logCreate).not.toHaveBeenCalled();
  });

  it("explains when starting fails", async () => {
    mocks.logCreate.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the timer.");
    expect(screen.queryByText("Timer Running")).not.toBeInTheDocument();
  });

  it("explains when sending a task for review fails", async () => {
    mocks.taskUpdate.mockRejectedValue(new Error("Not allowed"));
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByTitle("Send for review"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not send the task for review. Its status has not changed. (Not allowed)");
  });

  it("sends staff's own task to Review, never straight to Done", async () => {
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByTitle("Send for review"));
    await waitFor(() => expect(mocks.taskUpdate).toHaveBeenCalled());
    expect(mocks.taskUpdate.mock.calls[0][1]).toEqual({ status: "review" });
    expect(screen.queryByTitle("Mark done")).not.toBeInTheDocument();
  });

  it("lets an admin mark their own task done", async () => {
    mocks.user = { id: "staff-1", role: "admin", full_name: "Ada Admin" };
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByTitle("Mark done"));
    await waitFor(() => expect(mocks.taskUpdate).toHaveBeenCalled());
    expect(mocks.taskUpdate.mock.calls[0][1]).toEqual({ status: "done" });
  });

  it("explains when changing a task's status fails", async () => {
    mocks.taskUpdate.mockRejectedValue(new Error("Not allowed"));
    const user = userEvent.setup();
    renderMyDay();
    await user.click(await screen.findByTitle("Click to advance status"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not change the task's status. It has not changed. (Not allowed)");
  });

  it("asks after 4 hours without stopping the timer", async () => {
    mocks.logs = [running(4 * 60 + 5)];
    mocks.logUpdate.mockResolvedValue({});
    const user = userEvent.setup();
    renderMyDay();
    const notice = (await screen.findByText("Still working on this?")).closest("[role=status]");
    expect(mocks.logUpdate).not.toHaveBeenCalled();
    await user.click(within(notice).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(mocks.logUpdate).toHaveBeenCalledWith("run", expect.objectContaining({ duration_minutes: expect.any(Number) }), { base: expect.objectContaining({ id: "run" }) }));
  });
});
