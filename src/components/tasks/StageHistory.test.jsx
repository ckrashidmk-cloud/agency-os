// The stage history in an open task reads the database again after each saved move.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/taskApproval", async (importOriginal) => ({
  ...(await importOriginal()),
  loadStageEvents: (...args) => mocks.load(...args),
}));

import StageHistory from "./StageHistory";

const event = (id, from, to) => ({ id, task_id: "t1", actor_id: "u1", actor_role: "reviewer", from_status: from, to_status: to, created_at: "2026-12-29T10:00:00Z" });

beforeEach(() => { mocks.load.mockReset(); });

describe("StageHistory", () => {
  it("shows a move straight after it is saved, without reloading the page", async () => {
    mocks.load.mockResolvedValueOnce([event(1, "in_progress", "review")]);
    const { rerender } = render(<StageHistory taskId="t1" refreshKey="review||0" />);
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);

    // The move to Done has been saved: the sheet's key changes and the history is read again.
    mocks.load.mockResolvedValueOnce([event(1, "in_progress", "review"), event(2, "review", "done")]);
    rerender(<StageHistory taskId="t1" refreshKey="done||1" />);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("a stale earlier read never replaces the newer one", async () => {
    let finishOld;
    mocks.load.mockImplementationOnce(() => new Promise((resolve) => { finishOld = () => resolve([]); }));
    const { rerender } = render(<StageHistory taskId="t1" refreshKey="done||0" />);
    mocks.load.mockResolvedValueOnce([event(1, "review", "done")]);
    rerender(<StageHistory taskId="t1" refreshKey="done||1" />);
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
    finishOld();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});
