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
