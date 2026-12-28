// Tasks, opened from Client requests ("Create task"): the normal task form, filled in from the request.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  lists: {}, toast: vi.fn(), create: vi.fn(), linkTask: vi.fn(), dialogProps: null, sheetProps: null,
  user: { id: "admin-1", role: "admin" }, clients: [], users: [],
}));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => mocks.lists[name] || [],
    update: async (id, patch) => ({ id, ...patch }),
    delete: async () => null,
    create: (data) => mocks.create(name, data),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/remoteWorkService", () => ({ remoteWorkService: { listAvailability: async () => [] } }));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { uploadPrivateFile: vi.fn() } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/useLookups", () => ({
  useLookups: () => ({
    users: mocks.users, clients: mocks.clients, projects: [],
    userMap: Object.fromEntries(mocks.users.map((u) => [u.id, u])),
    clientMap: Object.fromEntries(mocks.clients.map((c) => [c.id, c])),
    projectMap: {}, loaded: true,
  }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/tasks/TaskKanban", () => ({ default: ({ tasks }) => <ul aria-label="Board">{tasks.map((task) => <li key={task.id}>{task.title}</li>)}</ul> }));
vi.mock("@/components/tasks/TaskDialog", () => ({ default: (props) => { mocks.dialogProps = props; return null; } }));
vi.mock("@/components/requests/PasteFromWhatsAppDialog", () => ({ default: () => null }));
vi.mock("@/components/tasks/TaskDetailsSheet", () => ({ default: (props) => { mocks.sheetProps = props; return null; } }));
vi.mock("@/lib/clientRequests", async (importOriginal) => ({
  ...(await importOriginal()),
  clientRequestService: { linkTask: (...args) => mocks.linkTask(...args), portalStatuses: async () => ({ c1: "none" }) },
}));

import Tasks from "./Tasks";

const JOB = { id: "j1", client_id: "c1", title: "Shop banner", description: "3 x 6 ft", status: "submitted", deadline: "2027-01-09", attachments: [{ key: "j1/a.jpg" }] };

beforeEach(() => {
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.clients = [{ id: "c1", company_name: "Asha Foods", intake_staff_id: "s1", intake_project_id: "" }];
  mocks.users = [{ id: "s1", full_name: "Anu", status: "active", role: "user" }];
  mocks.lists = { Task: [], JobRequest: [JOB], RequestComment: [] };
  mocks.create.mockReset().mockImplementation(async (_name, data) => ({ id: "t-new", ...data }));
  mocks.linkTask.mockReset().mockResolvedValue("t-new");
  mocks.toast.mockClear();
  mocks.dialogProps = null;
});

describe("Create task from a client request", () => {
  it("opens the normal task form filled in: client, title, message, date, staff member and files", async () => {
    render(<MemoryRouter initialEntries={["/tasks?fromRequest=j1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.dialogProps?.open).toBe(true));
    expect(mocks.dialogProps.task).toMatchObject({
      title: "Shop banner", description: "3 x 6 ft", client_id: "c1", deadline: "2027-01-09", assigned_to: "s1", job_request_id: "j1", request_files: [{ key: "j1/a.jpg" }],
    });
  });

  it("saving links the task to the request, which is then In progress", async () => {
    render(<MemoryRouter initialEntries={["/tasks?fromRequest=j1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.dialogProps?.open).toBe(true));
    await act(() => mocks.dialogProps.onSave({ title: "Shop banner", client_id: "c1" }, [], undefined));
    expect(mocks.create).toHaveBeenCalledWith("Task", expect.objectContaining({ job_request_id: "j1", request_files: [{ key: "j1/a.jpg" }] }));
    expect(mocks.linkTask).toHaveBeenCalledWith("j1");
  });

  it("a second task for the same request (another tab) is refused with a plain message", async () => {
    mocks.create.mockRejectedValueOnce(Object.assign(new Error("duplicate key value violates unique constraint \"agency_records_one_task_per_request\""), { code: "23505" }));
    render(<MemoryRouter initialEntries={["/tasks?fromRequest=j1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.dialogProps?.open).toBe(true));
    await expect(mocks.dialogProps.onSave({ title: "Shop banner", client_id: "c1" }, [], undefined)).rejects.toThrow("This request already has a task");
    expect(mocks.linkTask).not.toHaveBeenCalled();
  });

  it("a request that already has a task opens that task instead", async () => {
    mocks.lists.Task = [{ id: "t-old", title: "Shop banner", status: "todo", job_request_id: "j1", client_id: "c1" }];
    render(<MemoryRouter initialEntries={["/tasks?fromRequest=j1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "This request already has a task" })));
    expect(mocks.dialogProps?.open).not.toBe(true);
  });

  it("staff cannot make a task from a request", async () => {
    mocks.user = { id: "s1", role: "user" };
    render(<MemoryRouter initialEntries={["/tasks?fromRequest=j1"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "That request could not be opened" })));
    expect(mocks.dialogProps?.open).not.toBe(true);
  });

  it("the task shows the client's comments, and a client without a portal is said so", async () => {
    mocks.lists.Task = [{ id: "t-old", title: "Shop banner", status: "todo", job_request_id: "j1", client_id: "c1" }];
    mocks.lists.RequestComment = [{ id: "m1", job_id: "j1", author_role: "customer", body: "Use red" }];
    render(<MemoryRouter initialEntries={["/tasks?task=t-old"]}><Tasks /></MemoryRouter>);
    await waitFor(() => expect(mocks.sheetProps?.task?.id).toBe("t-old"));
    await waitFor(() => expect(mocks.sheetProps.requestComments).toEqual([expect.objectContaining({ body: "Use red" })]));
    expect(mocks.sheetProps.clientHasNoPortal).toBe(true);
  });
});
