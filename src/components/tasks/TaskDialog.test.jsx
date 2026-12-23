import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import TaskDialog from "./TaskDialog";

// Stable lists, as the Tasks page passes them (a new array each render would re-run the form reset).
const CLIENTS = [{ id: "c1", company_name: "Acme" }];
const NONE = [];

function renderDialog(task) {
  const onSave = vi.fn(async (data) => ({ id: task?.id || "new", ...data }));
  render(
    <TaskDialog open onOpenChange={() => {}} task={task} clients={CLIENTS} users={NONE} projects={NONE} workflows={NONE} stages={NONE} onSave={onSave} />,
  );
  return onSave;
}

describe("TaskDialog client rule", () => {
  it("lets an older task with no client be saved", async () => {
    const user = userEvent.setup();
    const onSave = renderDialog({ id: "n1", title: "Logo tweak", client_id: "", client_note: "Bright Bakery" });
    expect(screen.getByText("Added as “Bright Bakery”")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Task title *"));
    await user.type(screen.getByLabelText("Task title *"), "Logo tweak v2");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: "Logo tweak v2", client_id: "" });
    expect(onSave.mock.calls[0][2]).toBe("n1");
  });

  it("still requires a client for a new task", async () => {
    const user = userEvent.setup();
    const onSave = renderDialog(null);
    await user.type(screen.getByLabelText("Task title *"), "New thing");
    expect(screen.getByRole("button", { name: "Create Task" })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });
});
