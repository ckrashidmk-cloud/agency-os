import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TaskKanban from "./TaskKanban";

const lookups = {
  userMap: {},
  clientMap: { c1: { id: "c1", company_name: "Acme" } },
  projectMap: { p1: { id: "p1", name: "Website", client_id: "c1" } },
};

describe("TaskKanban cards", () => {
  it("shows the project when there is one and no 'No project' line otherwise", () => {
    render(
      <TaskKanban
        lookups={lookups}
        onOpen={() => {}}
        onMove={() => {}}
        tasks={[
          { id: "a", title: "With project", status: "todo", project_id: "p1" },
          { id: "b", title: "Without project", status: "todo", client_id: "c1" },
        ]}
      />,
    );
    expect(screen.getByText("Website")).toBeInTheDocument();
    expect(screen.queryByText("No project")).not.toBeInTheDocument();
  });
});

describe("Done column", () => {
  const done = Array.from({ length: 15 }, (_, n) => ({
    id: `d${n}`, title: `Done task ${n + 1}`, status: "done",
    updated_date: `2026-12-${String(n + 1).padStart(2, "0")}T10:00:00Z`,
  }));

  it("shows the 10 latest finished, counts all 15, and Show more reveals the rest", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<TaskKanban lookups={lookups} onOpen={() => {}} onMove={() => {}} tasks={[...done, { id: "t", title: "Open task", status: "todo" }]} />);
    expect(screen.getByLabelText("15 tasks")).toHaveTextContent("15");
    expect(screen.getAllByText(/^Done task/)).toHaveLength(10);
    // The latest finished first: task 15 is shown, task 1 to 5 wait for Show more.
    expect(screen.getByText("Done task 15")).toBeInTheDocument();
    expect(screen.queryByText("Done task 5")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show more (5 more)" }));
    expect(screen.getAllByText(/^Done task/)).toHaveLength(15);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
    expect(screen.getByLabelText("15 tasks")).toHaveTextContent("15");
  });

  it("other columns are never cut short", () => {
    const todo = Array.from({ length: 15 }, (_, n) => ({ id: `t${n}`, title: `Todo ${n}`, status: "todo" }));
    render(<TaskKanban lookups={lookups} onOpen={() => {}} onMove={() => {}} tasks={todo} />);
    expect(screen.getAllByText(/^Todo /)).toHaveLength(15);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });
});

describe("approval on the board", () => {
  const staffBlock = (task, to) => (to === "done" ? "Requires Reviewer/Admin approval. You cannot approve your own task." : "");

  it("locks Move to Done for people who cannot approve, saying why", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const { vi } = await import("vitest");
    const user = userEvent.setup();
    const onMove = vi.fn();
    render(<TaskKanban lookups={lookups} onOpen={() => {}} onMove={onMove} moveBlock={staffBlock} tasks={[{ id: "r", title: "Poster", status: "review", assigned_to: "s" }]} />);
    await user.click(screen.getByRole("button", { name: "Task actions" }));
    const item = await screen.findByRole("menuitem", { name: /Move to Done/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("Requires Reviewer/Admin approval");
    expect(screen.getByRole("menuitem", { name: /Move to In Progress/ })).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
  });

  it("shows Approve and Send back on Review cards for approvers", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const { vi } = await import("vitest");
    const user = userEvent.setup();
    const onMove = vi.fn().mockResolvedValue(undefined);
    render(<TaskKanban lookups={lookups} onOpen={() => {}} onMove={onMove} canApprove={() => true} tasks={[{ id: "r", title: "Poster", status: "review", assigned_to: "s" }]} />);
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(onMove).toHaveBeenLastCalledWith("r", "done");
    await user.click(screen.getByRole("button", { name: "Send back" }));
    expect(onMove).toHaveBeenLastCalledWith("r", "in_progress");
  });

  it("shows the category and the send-back reason on the card", () => {
    render(<TaskKanban lookups={{ ...lookups, userMap: { m: { full_name: "Mina Lead" } } }} onOpen={() => {}} onMove={() => {}} tasks={[{ id: "x", title: "Menu card", status: "in_progress", category: "Menu", review_note: "Prices are wrong", review_note_by: "m" }]} />);
    expect(screen.getByText("Menu")).toBeInTheDocument();
    expect(screen.getByText("Changes requested by Mina:")).toBeInTheDocument();
    expect(screen.getByText("Prices are wrong")).toBeInTheDocument();
  });
});
