import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const TASK = { id: "t1", title: "Write launch post", status: "todo", priority: "high", project_id: "p1", workflow_id: "wf1", workflow_stage_id: "st1" };
const JOB = { id: "j1", project_id: "p1", client_id: "c1" };

const mocks = vi.hoisted(() => ({
  lists: {},
  toast: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  dialogProps: null,
  sheetProps: null,
  user: { id: "admin-1", role: "admin" },
  clients: [],
  projects: [],
  users: [],
}));

// Each list is a function so a test can make it fail, then succeed on retry.
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: () => mocks.lists[name](),
    update: (...args) => mocks.update(...args),
    delete: (...args) => mocks.remove(...args),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/remoteWorkService", () => ({ remoteWorkService: { listAvailability: () => mocks.lists.Availability() } }));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { uploadPrivateFile: vi.fn() } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
// Staff only receive the clients they can access from the server; tests pass that list in.
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: mocks.users,
    clients: mocks.clients,
    projects: mocks.projects,
    userMap: Object.fromEntries(mocks.users.map((u) => [u.id, u])),
    clientMap: Object.fromEntries(mocks.clients.map((c) => [c.id, c])),
    projectMap: Object.fromEntries(mocks.projects.map((p) => [p.id, p])),
    loaded: true,
  }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/tasks/TaskKanban", () => ({
  default: (props) => { mocks.kanbanProps = props; return <ul aria-label="Board">{props.tasks.map((task) => <li key={task.id}>{task.title}</li>)}</ul>; },
}));
vi.mock("@/components/tasks/TaskDialog", () => ({
  default: (props) => { mocks.dialogProps = props; return null; },
}));
vi.mock("@/components/requests/PasteFromWhatsAppDialog", () => ({
  default: (props) => { mocks.pasteProps = props; return <p>Paste dialog open</p>; },
}));
vi.mock("@/components/tasks/TaskDetailsSheet", () => ({
  default: (props) => { mocks.sheetProps = props; return null; },
}));

import Tasks from "./Tasks";

const ok = (value) => () => Promise.resolve(value);
const fail = () => Promise.reject(new Error("network down"));

function allLoad() {
  mocks.lists = {
    Task: ok([TASK]),
    Workflow: ok([{ id: "wf1", name: "Content", applies_to_module: "tasks" }]),
    WorkflowStage: ok([{ id: "st1", workflow_id: "wf1", stage_name: "Draft" }]),
    Availability: ok([]),
    JobRequest: ok([JOB]),
    JobDelivery: ok([]),
  };
}

describe("Tasks filter bar and view", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    window.localStorage.clear();
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.clients = [{ id: "c1", company_name: "Acme" }];
    mocks.projects = [];
    mocks.users = [];
    mocks.lists.Task = ok([
      { id: "a", title: "Drafting", status: "in_progress", client_id: "c1" },
      { id: "b", title: "Finished", status: "done", client_id: "c1" },
    ]);
  });

  it("keeps Search, Assignee and Client visible and the rest behind Filters", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Drafting");
    expect(screen.getByRole("textbox", { name: "Search tasks" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Filter by assignee" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Filter by client" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Filter by status" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Filters" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("combobox", { name: "Filter by status" })).toBeInTheDocument();
  });

  it("counts hidden filters on the button and shows every active filter as a removable chip", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Drafting");
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("combobox", { name: "Filter by status" }));
    await user.click(await screen.findByRole("option", { name: "In Progress" }));
    expect(screen.getByRole("button", { name: "Filters (1)" })).toBeInTheDocument();
    const chips = screen.getByRole("list", { name: "Active filters" });
    const chip = within(chips).getByRole("button", { name: "Remove filter Status: In Progress" });
    const board = screen.getByRole("list", { name: "Board" });
    expect(within(board).queryByText("Finished")).not.toBeInTheDocument();
    await user.click(chip);
    expect(screen.queryByRole("list", { name: "Active filters" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Board" })).getByText("Finished")).toBeInTheDocument();
  });

  it("shows a summary box choice as a chip too", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Drafting");
    await user.click(within(screen.getByRole("region", { name: "Task summary" })).getByRole("button", { name: /Completed/ }));
    await user.click(screen.getByRole("button", { name: "Remove filter Completed" }));
    expect(within(screen.getByRole("list", { name: "Board" })).getByText("Drafting")).toBeInTheDocument();
  });

  it("remembers Board or List on this device", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Drafting");
    await user.click(screen.getByRole("tab", { name: "List" }));
    expect(window.localStorage.getItem("agency-os.tasks.view")).toBe("list");
    unmount();
    render(<Tasks />, { wrapper: MemoryRouter });
    expect(await screen.findByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("list", { name: "Board" })).not.toBeInTheDocument();
  });
});

describe("New task from a link (?new=1&client=)", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.clients = [{ id: "c1", company_name: "Acme" }];
    mocks.projects = [];
    mocks.dialogProps = null;
  });

  function LocationProbe() {
    const location = useLocation();
    return <output aria-label="location">{location.pathname}{location.search}</output>;
  }
  const renderAt = (path) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/tasks" element={<><Tasks /><LocationProbe /></>} />
        <Route path="/my-day" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );

  it("admins get New Task with the client filled in, and the link is cleared", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.users = [];
    renderAt("/tasks?new=1&client=c1");
    await waitFor(() => expect(mocks.dialogProps?.open).toBe(true));
    expect(mocks.dialogProps.task).toEqual({ client_id: "c1" });
    expect(screen.getByRole("status", { name: "location" })).toHaveTextContent(/^\/tasks$/);
  });

  it("staff who cannot create team tasks are sent to My Day quick add with the client", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    mocks.users = [];
    renderAt("/tasks?new=1&client=c1");
    await waitFor(() => expect(screen.getByRole("status", { name: "location" })).toHaveTextContent("/my-day?quickadd=1&client=c1"));
  });
});

describe("deleting a task", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.clients = [];
    mocks.projects = [];
    mocks.users = [];
    mocks.remove.mockReset();
    mocks.remove.mockResolvedValue({});
  });

  it("asks in the app, naming the task, and only deletes after Delete task", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    await user.click(screen.getByRole("tab", { name: "List" }));
    await user.click(screen.getByRole("button", { name: "Delete Write launch post" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete the task “Write launch post”?" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mocks.remove).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete Write launch post" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete task" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("t1"));
  });
});

describe("Tasks opened from a Dashboard link", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.user = { id: "staff-1", role: "user" };
    mocks.clients = [];
    mocks.projects = [];
    mocks.users = [];
    mocks.lists.Task = ok([
      { id: "a", title: "Mine, no client", status: "todo", assigned_to: "staff-1" },
      { id: "b", title: "Mine, has client", status: "todo", assigned_to: "staff-1", client_id: "c1" },
      { id: "c", title: "Overdue and mine", status: "todo", assigned_to: "staff-1", client_id: "c1", deadline: "2020-01-01" },
    ]);
  });

  it("?filter=needs_client&assignee=me shows only my tasks that need a client", async () => {
    render(<MemoryRouter initialEntries={["/tasks?filter=needs_client&assignee=me"]}><Tasks /></MemoryRouter>);
    const board = await screen.findByRole("list", { name: "Board" });
    expect(within(board).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Mine, no client"]);
  });

  it("?filter=overdue shows only overdue tasks", async () => {
    render(<MemoryRouter initialEntries={["/tasks?filter=overdue"]}><Tasks /></MemoryRouter>);
    const board = await screen.findByRole("list", { name: "Board" });
    expect(within(board).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Overdue and mine"]);
  });
});

describe("Tasks loading", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.toast.mockReset();
    mocks.update.mockReset();
    mocks.update.mockImplementation(async (id, patch) => ({ ...TASK, ...patch, id }));
    mocks.dialogProps = null;
    mocks.sheetProps = null;
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.clients = [];
    mocks.projects = [];
    mocks.users = [];
  });

  it("shows the full error with Retry when Tasks fails, never the empty state or counts", async () => {
    mocks.lists.Task = fail;
    mocks.lists.Workflow = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    expect(await screen.findByText(/Couldn’t load tasks/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("No tasks yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Task summary" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t load:/)).not.toBeInTheDocument();
  });

  it("Retry loads the tasks once the list is back", async () => {
    mocks.lists.Task = fail;
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    mocks.lists.Task = ok([TASK]);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Write launch post")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the tasks and a banner naming the other lists that failed", async () => {
    mocks.lists.Availability = fail;
    mocks.lists.JobDelivery = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    expect(await screen.findByText("Write launch post")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load: Staff availability, Customer deliveries.");
  });

  it("keeps data that already loaded when a retry fails", async () => {
    const user = userEvent.setup();
    mocks.lists.Availability = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    // On retry the tasks and jobs fail too: the ones already on screen stay.
    mocks.lists.Task = fail;
    mocks.lists.JobRequest = fail;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load: Tasks, Staff availability, Customer jobs."));
    expect(screen.getByText("Write launch post")).toBeInTheDocument();
    expect(mocks.dialogProps.workflows).toHaveLength(1);
  });

  it("keeps a task's workflow and stage when Workflows failed", async () => {
    mocks.lists.Workflow = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    expect(mocks.dialogProps.workflowsUnavailable).toBe(true);
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: undefined, workflow_stage_id: undefined }, [], "t1"));
    expect(mocks.update).toHaveBeenCalledWith("t1", expect.objectContaining({ title: "Renamed", workflow_id: "wf1", workflow_stage_id: "st1" }), expect.objectContaining({ base: expect.any(Object) }));
  });

  it("keeps a task's workflow and stage when Workflow stages failed", async () => {
    mocks.lists.WorkflowStage = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: "other", workflow_stage_id: undefined }, [], "t1"));
    expect(mocks.update).toHaveBeenCalledWith("t1", expect.objectContaining({ workflow_id: "wf1", workflow_stage_id: "st1" }), expect.objectContaining({ base: expect.any(Object) }));
  });

  it("saves workflow changes normally when both lists loaded", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    expect(mocks.dialogProps.workflowsUnavailable).toBe(false);
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: undefined, workflow_stage_id: undefined }, [], "t1"));
    const patch = mocks.update.mock.calls[0][1];
    expect(patch.workflow_id).toBeUndefined();
    expect(patch.workflow_stage_id).toBeUndefined();
  });

  it("says customer jobs could not be loaded when publishing without them", async () => {
    mocks.lists.JobRequest = fail;
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    expect(mocks.sheetProps.customerJobsUnavailable).toBe(true);
    let result;
    await act(async () => { result = await mocks.sheetProps.onPublishCustomerDelivery(TASK, { title: "Final", description: "", files: [] }); });
    expect(result).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Customer jobs could not be loaded" }));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "No customer job is linked" }));
  });

  it("still says no customer job is linked when jobs loaded but none matches", async () => {
    mocks.lists.JobRequest = ok([]);
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Write launch post");
    await act(() => mocks.sheetProps.onPublishCustomerDelivery(TASK, { title: "Final", description: "", files: [] }));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No customer job is linked" }));
  });
});

const ACME = { id: "c1", company_name: "Acme" };
const BETA = { id: "c2", company_name: "Beta" };
const LOGO = { id: "n1", title: "Logo tweak", status: "todo", priority: "medium", client_id: "", client_note: "Bright Bakery", assigned_to: "staff-1" };
const FLYER = { id: "n2", title: "Flyer", status: "todo", priority: "medium", project_id: "p-none", assigned_to: "staff-2" };
const BROCHURE = { id: "t2", title: "Brochure", status: "todo", priority: "medium", client_id: "c1", assigned_to: "staff-2" };
const BANNER = { id: "t3", title: "Banner", status: "todo", priority: "medium", project_id: "p-beta", assigned_to: "staff-2" };

function clientSetup({ user = { id: "admin-1", role: "admin" }, clients = [ACME, BETA] } = {}) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  allLoad();
  mocks.lists.Task = ok([LOGO, FLYER, BROCHURE, BANNER]);
  mocks.user = user;
  mocks.clients = clients;
  mocks.projects = [{ id: "p-none", name: "Loose ends", client_id: "" }, { id: "p-beta", name: "Beta site", client_id: "c2" }];
  mocks.users = [];
  mocks.toast.mockReset();
  mocks.update.mockReset();
  mocks.update.mockImplementation(async (id, patch) => ({ id, ...patch }));
}

async function openList(user) {
  await screen.findByText("Logo tweak");
  await user.click(screen.getByRole("tab", { name: "List" }));
  return screen.findByRole("table");
}

async function choose(user, combobox, optionName) {
  await user.click(combobox);
  await user.click(await screen.findByRole("option", { name: optionName }));
}

describe("Needs client (admin)", () => {
  beforeEach(() => clientSetup());

  it("counts tasks with no client on the task or its project, and filters to them", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo tweak");
    const pill = screen.getByRole("button", { name: /Needs client/ });
    expect(pill).toHaveTextContent("2");
    await user.click(pill);
    const board = screen.getByRole("list", { name: "Board" });
    expect(within(board).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Logo tweak", "Flyer"]);
  });

  it("labels those tasks, with the typed client name, and sets a client from the row", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    expect(within(table).getByText("Needs client: Bright Bakery")).toBeInTheDocument();
    expect(within(table).getByText("Needs client")).toBeInTheDocument();
    await choose(user, within(table).getByRole("combobox", { name: "Set client for Logo tweak" }), "Acme");
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("n1", { client_id: "c1", client_note: "" }));
    await waitFor(() => expect(within(table).queryByText("Needs client: Bright Bakery")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /Needs client/ })).toHaveTextContent("1");
  });

  it("sets a client on several tasks after confirming, skipping other clients' projects and reporting failures", async () => {
    mocks.update.mockImplementation(async (id, patch) => {
      if (id === "n2") throw new Error("Network down");
      return { id, ...patch };
    });
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    for (const title of ["Logo tweak", "Flyer", "Banner"]) await user.click(within(table).getByRole("checkbox", { name: `Select ${title}` }));
    const bar = screen.getByLabelText("Selected tasks");
    expect(bar).toHaveTextContent("3 selected");
    await choose(user, within(bar).getByRole("combobox", { name: "Client for selected tasks" }), "Acme");
    await user.click(within(bar).getByRole("button", { name: "Set client" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Set client on 2 tasks?");
    expect(dialog).toHaveTextContent("1 will be skipped because their project belongs to a different client");
    expect(within(dialog).getByText("Banner")).toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Change 2 tasks" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenCalledWith("n1", { client_id: "c1", client_note: "" });
    expect(mocks.update).not.toHaveBeenCalledWith("t3", expect.anything());
    const report = screen.getByText(/set to Acme/).closest("[role=status]");
    expect(report).toHaveTextContent("1 task set to Acme.");
    expect(report).toHaveTextContent("Failed (1)");
    expect(report).toHaveTextContent("Flyer: Network down");
    expect(report).toHaveTextContent("Skipped (1)");
    expect(report).toHaveTextContent("Banner");
    // The failed task stays selected for a retry.
    expect(within(table).getByRole("checkbox", { name: "Select Flyer" })).toHaveAttribute("data-state", "checked");
    expect(within(table).getByRole("checkbox", { name: "Select Logo tweak" })).toHaveAttribute("data-state", "unchecked");
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Some tasks were not changed" }));
  });

  it("leaves out tasks that already have a different client unless replacing is ticked", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    for (const title of ["Logo tweak", "Brochure"]) await user.click(within(table).getByRole("checkbox", { name: `Select ${title}` }));
    const bar = screen.getByLabelText("Selected tasks");
    await choose(user, within(bar).getByRole("combobox", { name: "Client for selected tasks" }), "Beta");
    await user.click(within(bar).getByRole("button", { name: "Set client" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Set client on 1 task?");
    expect(dialog).toHaveTextContent("1 already has a different client and will be left out:");
    expect(dialog).toHaveTextContent("Brochure: currently Acme");
    const replace = within(dialog).getByRole("checkbox", { name: "Replace existing clients too" });
    expect(replace).toHaveAttribute("data-state", "unchecked");

    await user.click(within(dialog).getByRole("button", { name: "Change 1 task" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith("n1", { client_id: "c2", client_note: "" });
    expect(screen.getByText(/set to Beta/).closest("[role=status]")).toHaveTextContent("Kept their client (1):Brochure (Acme)");
  });

  it("replaces existing clients when asked", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    for (const title of ["Logo tweak", "Brochure"]) await user.click(within(table).getByRole("checkbox", { name: `Select ${title}` }));
    const bar = screen.getByLabelText("Selected tasks");
    await choose(user, within(bar).getByRole("combobox", { name: "Client for selected tasks" }), "Beta");
    await user.click(within(bar).getByRole("button", { name: "Set client" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: "Replace existing clients too" }));
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Set client on 2 tasks?");
    expect(dialog).toHaveTextContent("and will be changed:");
    await user.click(within(dialog).getByRole("button", { name: "Change 2 tasks" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
    expect(mocks.update).toHaveBeenCalledWith("t2", { client_id: "c2", client_note: "" });
  });

  it("starts each confirmation with replacing turned off", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    await user.click(within(table).getByRole("checkbox", { name: "Select Brochure" }));
    const bar = screen.getByLabelText("Selected tasks");
    await choose(user, within(bar).getByRole("combobox", { name: "Client for selected tasks" }), "Beta");
    await user.click(within(bar).getByRole("button", { name: "Set client" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: "Replace existing clients too" }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(within(bar).getByRole("button", { name: "Set client" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: "Replace existing clients too" })).toHaveAttribute("data-state", "unchecked");
    expect(within(dialog).getByRole("button", { name: "Change 0 tasks" })).toBeDisabled();
  });

  it("will not set a client that conflicts with the task's project", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo tweak");
    let result;
    await act(async () => { result = await mocks.sheetProps.onSetClient(BANNER, "c1"); });
    expect(result).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Client not set", description: "Its project belongs to a different client." }));
  });
});

describe("Needs client (staff)", () => {
  beforeEach(() => clientSetup({ user: { id: "staff-1", role: "user" }, clients: [ACME] }));

  it("Paste from WhatsApp opens with only the clients they can access", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await user.click(await screen.findByRole("button", { name: "Paste from WhatsApp" }));
    expect(screen.getByText("Paste dialog open")).toBeInTheDocument();
    expect(mocks.pasteProps.clients).toEqual([ACME]);
  });

  it("shows the label and a picker of only their clients on tasks they can edit, without the admin tools", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const table = await openList(user);
    expect(screen.queryByRole("button", { name: /Needs client/ })).not.toBeInTheDocument();
    expect(within(table).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(table).queryByText("Flyer")).not.toBeInTheDocument();
    await user.click(within(table).getByRole("combobox", { name: "Set client for Logo tweak" }));
    const options = within(await screen.findByRole("listbox")).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Acme"]);
    await user.click(screen.getByRole("option", { name: "Acme" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("n1", { client_id: "c1", client_note: "" }));
  });

  it("cannot set a client they cannot access", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo tweak");
    await act(() => mocks.sheetProps.onSetClient(LOGO, "c2"));
    expect(mocks.update).not.toHaveBeenCalled();
    await expect(mocks.dialogProps.onSave({ title: "Logo tweak", client_id: "c2", assigned_to: "staff-1" }, [], "n1"))
      .rejects.toThrow("You can only choose clients you can access.");
  });

  it("can still save other changes to an old task that has no client", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo tweak");
    await act(() => mocks.dialogProps.onSave({ title: "Logo tweak v2", client_id: "", assigned_to: "staff-1" }, [], "n1"));
    expect(mocks.update).toHaveBeenCalledWith("n1", expect.objectContaining({ title: "Logo tweak v2", client_id: "" }), expect.objectContaining({ base: expect.any(Object) }));
  });

  it("clears the client note when the full form sets a client", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo tweak");
    await act(() => mocks.dialogProps.onSave({ title: "Logo tweak", client_id: "c1", assigned_to: "staff-1" }, [], "n1"));
    expect(mocks.update).toHaveBeenCalledWith("n1", expect.objectContaining({ client_id: "c1", client_note: "" }), expect.objectContaining({ base: expect.any(Object) }));
  });
});

describe("a link to one task (from a notification)", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.user = { id: "staff-1", role: "user" };
    mocks.clients = [];
    mocks.projects = [];
    mocks.users = [];
    mocks.sheetProps = null;
  });

  it("?task= opens that task once the list has loaded", async () => {
    mocks.lists.Task = ok([{ ...TASK, assigned_to: "staff-1" }]);
    render(<MemoryRouter initialEntries={["/tasks?task=t1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.sheetProps?.open).toBe(true));
    expect(mocks.sheetProps.task).toMatchObject({ id: "t1" });
  });

  it("a task this person can no longer see does not open, and says so", async () => {
    // The database no longer sends it to them.
    mocks.lists.Task = ok([]);
    render(<MemoryRouter initialEntries={["/tasks?task=t1"]}><Tasks /></MemoryRouter>);
    expect(await screen.findByText("You no longer have access to that task, or it was removed.")).toBeInTheDocument();
    expect(mocks.sheetProps?.open).not.toBe(true);
  });
});

describe("category bar", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    window.localStorage.clear();
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.clients = [{ id: "c1", company_name: "Acme" }];
    mocks.projects = [];
    mocks.users = [];
    mocks.lists.Task = ok([
      { id: "a", title: "Logo", status: "todo", category: "Designs", client_id: "c1", deadline: "2020-01-01" },
      { id: "b", title: "Banner", status: "in_progress", category: "Designs", client_id: "c1" },
      { id: "c", title: "Old logo", status: "done", category: "Designs", client_id: "c1" },
      { id: "d", title: "Lunch menu", status: "review", category: "Menu", client_id: "c1" },
      { id: "e", title: "Loose end", status: "todo", client_id: "c1" },
    ]);
  });

  it("shows pending counts per category, with an overdue mark", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    const bar = await screen.findByRole("navigation", { name: "Task categories" });
    expect(within(bar).getByRole("button", { name: "All Categories, 4 pending" })).toHaveAttribute("aria-pressed", "true");
    expect(within(bar).getByRole("button", { name: "Designs, 2 pending, 1 overdue" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Menu, 1 pending" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "No category, 1 pending" })).toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /Posters/ })).not.toBeInTheDocument();
  });

  it("filters the board at once and works with search; clicking again clears it", async () => {
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    const bar = await screen.findByRole("navigation", { name: "Task categories" });
    await user.click(within(bar).getByRole("button", { name: /Designs/ }));
    const board = screen.getByRole("list", { name: "Board" });
    expect(within(board).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Logo", "Banner", "Old logo"]);
    expect(within(screen.getByRole("list", { name: "Active filters" })).getByRole("button", { name: "Remove filter Category: Designs" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search tasks" }), "ban");
    expect(within(board).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Banner"]);
    // Counts follow the other filters too.
    expect(within(bar).getByRole("button", { name: "Designs, 1 pending" })).toBeInTheDocument();
    await user.click(within(bar).getByRole("button", { name: /Designs/ }));
    expect(within(bar).getByRole("button", { name: /All Categories/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("offers the categories in the task form", async () => {
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Logo");
    expect(mocks.dialogProps.categories.slice(0, 7)).toEqual(["Designs", "Posters", "Menu", "Web/Dev", "Print/Packaging", "Video", "Ads"]);
  });
});

describe("approval rules on the Tasks page", () => {
  const REVIEW = { id: "r1", title: "Poster draft", status: "review", assigned_to: "staff-1", reviewer_id: "rev-1", client_id: "c1" };
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    window.localStorage.clear();
    mocks.toast.mockReset();
    mocks.update.mockReset();
    mocks.update.mockImplementation(async (id, changes) => ({ ...REVIEW, ...changes, id }));
    mocks.clients = [{ id: "c1", company_name: "Acme" }];
    mocks.projects = [];
    mocks.lists.Task = ok([REVIEW]);
  });

  it("refuses Done for the assignee, without saving", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    mocks.users = [];
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    expect(mocks.kanbanProps.moveBlock(REVIEW, "done")).toMatch(/Requires Reviewer\/Admin approval/);
    expect(mocks.kanbanProps.canApprove(REVIEW)).toBe(false);
    await act(async () => { await mocks.kanbanProps.onMove("r1", "done"); });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not allowed" }));
  });

  it("tells the open task's stage history to reload only once a move is saved", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    let finish;
    mocks.update.mockImplementation((id, changes) => new Promise((resolve) => { finish = () => resolve({ ...REVIEW, ...changes, id }); }));
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    const before = mocks.sheetProps.stageSaves;
    let moving;
    act(() => { moving = mocks.kanbanProps.onMove("r1", "done"); });
    // Saving: the database has no history for it yet.
    expect(mocks.sheetProps.stageSaves).toBe(before);
    await act(async () => { finish(); await moving; });
    expect(mocks.sheetProps.stageSaves).toBe(before + 1);
  });

  it("does not reload the stage history when the move is refused", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    mocks.update.mockRejectedValue(new Error("You don't have permission to change this."));
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    const before = mocks.sheetProps.stageSaves;
    await act(async () => { await mocks.kanbanProps.onMove("r1", "done"); });
    expect(mocks.sheetProps.stageSaves).toBe(before);
  });

  it("keeps staff from creating a task as Done", async () => {
    mocks.user = { id: "staff-1", role: "user" };
    mocks.users = [];
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    expect(mocks.dialogProps.statusBlock(null, "done")).toMatch(/cannot start as Done/);
    expect(mocks.dialogProps.statusBlock(null, "review")).toBe("");
  });

  it("shows the reviewer the tasks they review and lets them approve", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    expect(mocks.kanbanProps.canApprove(REVIEW)).toBe(true);
    await act(async () => { await mocks.kanbanProps.onMove("r1", "done"); });
    expect(mocks.update).toHaveBeenCalledWith("r1", expect.objectContaining({ status: "done" }));
  });

  it("asks the reviewer for a reason before sending back, and saves it", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    const user = userEvent.setup();
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    await act(async () => { await mocks.kanbanProps.onMove("r1", "in_progress"); });
    expect(mocks.update).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "Send back to In Progress" });
    const send = within(dialog).getByRole("button", { name: "Send back" });
    expect(send).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Reason (required)"), "Logo too small");
    await user.click(send);
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("r1", expect.objectContaining({ status: "in_progress", stage_note: "Logo too small" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a save that changes nothing (0 rows) shows an error and puts the task back, never 'updated'", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    const { NoPermissionError } = await vi.importActual("@/lib/dataClient");
    mocks.update.mockRejectedValue(new NoPermissionError());
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    await act(async () => { await mocks.kanbanProps.onMove("r1", "done"); });
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not update task", description: "You don't have permission to change this.", variant: "destructive" }));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Task updated" }));
    await waitFor(() => expect(mocks.kanbanProps.tasks.find((item) => item.id === "r1").status).toBe("review"));
  });

  it("a reviewer from outside the team may move the task but not edit it", async () => {
    mocks.user = { id: "rev-1", role: "user" };
    mocks.users = [];
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    expect(mocks.kanbanProps.moveBlock({ ...REVIEW, status: "todo" }, "in_progress")).toMatch(/only once it is in Review/);
    await act(async () => { await mocks.sheetProps.onChecklistChange(REVIEW, { checklist_json: "[]" }); });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Permission required" }));
  });

  it("lets the assignee's manager approve", async () => {
    mocks.user = { id: "mgr-1", role: "user" };
    mocks.users = [{ id: "staff-1", status: "active", reporting_manager_id: "mgr-1" }];
    render(<Tasks />, { wrapper: MemoryRouter });
    await screen.findByText("Poster draft");
    expect(mocks.kanbanProps.canApprove(REVIEW)).toBe(true);
  });
});
