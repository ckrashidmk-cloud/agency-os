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
