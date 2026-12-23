import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const TASK = { id: "t1", title: "Write launch post", status: "todo", priority: "high", project_id: "p1", workflow_id: "wf1", workflow_stage_id: "st1" };
const JOB = { id: "j1", project_id: "p1", client_id: "c1" };

const mocks = vi.hoisted(() => ({
  lists: {},
  toast: vi.fn(),
  update: vi.fn(),
  dialogProps: null,
  sheetProps: null,
}));

// Each list is a function so a test can make it fail, then succeed on retry.
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: () => mocks.lists[name](),
    update: (...args) => mocks.update(...args),
    create: async (data) => ({ id: "new", ...data }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/remoteWorkService", () => ({ remoteWorkService: { listAvailability: () => mocks.lists.Availability() } }));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { uploadPrivateFile: vi.fn() } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({ users: [], clients: [], projects: [], userMap: {}, clientMap: {}, projectMap: {} }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/tasks/TaskKanban", () => ({
  default: ({ tasks }) => <ul aria-label="Board">{tasks.map((task) => <li key={task.id}>{task.title}</li>)}</ul>,
}));
vi.mock("@/components/tasks/TaskDialog", () => ({
  default: (props) => { mocks.dialogProps = props; return null; },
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

describe("Tasks loading", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    allLoad();
    mocks.toast.mockReset();
    mocks.update.mockReset();
    mocks.update.mockImplementation(async (id, patch) => ({ ...TASK, ...patch, id }));
    mocks.dialogProps = null;
    mocks.sheetProps = null;
  });

  it("shows the full error with Try again when Tasks fails, never the empty state", async () => {
    mocks.lists.Task = fail;
    mocks.lists.Workflow = fail;
    render(<Tasks />);
    expect(await screen.findByText("Could not load tasks. Please try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("No tasks yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t load:/)).not.toBeInTheDocument();
  });

  it("Try again loads the tasks once the list is back", async () => {
    mocks.lists.Task = fail;
    const user = userEvent.setup();
    render(<Tasks />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    mocks.lists.Task = ok([TASK]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Write launch post")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the tasks and a banner naming the other lists that failed", async () => {
    mocks.lists.Availability = fail;
    mocks.lists.JobDelivery = fail;
    render(<Tasks />);
    expect(await screen.findByText("Write launch post")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load: Staff availability, Customer deliveries.");
  });

  it("keeps data that already loaded when a retry fails", async () => {
    const user = userEvent.setup();
    mocks.lists.Availability = fail;
    render(<Tasks />);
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
    render(<Tasks />);
    await screen.findByText("Write launch post");
    expect(mocks.dialogProps.workflowsUnavailable).toBe(true);
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: undefined, workflow_stage_id: undefined }, [], "t1"));
    expect(mocks.update).toHaveBeenCalledWith("t1", expect.objectContaining({ title: "Renamed", workflow_id: "wf1", workflow_stage_id: "st1" }));
  });

  it("keeps a task's workflow and stage when Workflow stages failed", async () => {
    mocks.lists.WorkflowStage = fail;
    render(<Tasks />);
    await screen.findByText("Write launch post");
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: "other", workflow_stage_id: undefined }, [], "t1"));
    expect(mocks.update).toHaveBeenCalledWith("t1", expect.objectContaining({ workflow_id: "wf1", workflow_stage_id: "st1" }));
  });

  it("saves workflow changes normally when both lists loaded", async () => {
    render(<Tasks />);
    await screen.findByText("Write launch post");
    expect(mocks.dialogProps.workflowsUnavailable).toBe(false);
    await act(() => mocks.dialogProps.onSave({ title: "Renamed", workflow_id: undefined, workflow_stage_id: undefined }, [], "t1"));
    const patch = mocks.update.mock.calls[0][1];
    expect(patch.workflow_id).toBeUndefined();
    expect(patch.workflow_stage_id).toBeUndefined();
  });

  it("says customer jobs could not be loaded when publishing without them", async () => {
    mocks.lists.JobRequest = fail;
    render(<Tasks />);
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
    render(<Tasks />);
    await screen.findByText("Write launch post");
    await act(() => mocks.sheetProps.onPublishCustomerDelivery(TASK, { title: "Final", description: "", files: [] }));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No customer job is linked" }));
  });
});
