import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ logs: [], update: vi.fn() }));
// The database as it was before 20270118000000: no timer functions, so the app saves
// timers the old way (the fallback that old pages also use).
vi.mock("@/lib/supabaseClient", async (importOriginal) => ({
  ...(await importOriginal()),
  requireSupabase: () => ({ rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) }),
}));
vi.mock("@/lib/dataClient", () => ({
  db: { entities: {
    TimeLog: { filter: async () => ({ items: mocks.logs }), update: (...args) => mocks.update(...args) },
    Task: { get: async () => ({ id: "t1", title: "Onam campaign" }) },
  } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "user" } }) }));

import ForgottenTimerPrompt from "./ForgottenTimerPrompt";

const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

beforeEach(() => {
  window.sessionStorage.clear();
  mocks.update.mockReset();
  mocks.update.mockImplementation(async (id, patch) => ({ id, ...patch }));
  mocks.logs = [{ id: "run", user_id: "u1", task_id: "t1", start_time: hoursAgo(9) }];
});

describe("Are you still working?", () => {
  it("asks after 8 hours; Keep going closes it and saves nothing", async () => {
    const user = userEvent.setup();
    render(<ForgottenTimerPrompt />);
    expect(await screen.findByRole("dialog", { name: "Are you still working?" })).toHaveTextContent("Onam campaign");
    await user.click(screen.getByRole("button", { name: "Keep going" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("after Keep going it is not asked again this visit, but is on the next visit", async () => {
    const user = userEvent.setup();
    const first = render(<ForgottenTimerPrompt />);
    await user.click(await screen.findByRole("button", { name: "Keep going" }));
    first.unmount();
    // Another page in the same visit.
    const second = render(<ForgottenTimerPrompt />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
    second.unmount();
    // The app is opened again.
    window.sessionStorage.clear();
    render(<ForgottenTimerPrompt />);
    expect(await screen.findByRole("dialog", { name: "Are you still working?" })).toBeInTheDocument();
  });

  it("does not ask before 8 hours", async () => {
    mocks.logs = [{ id: "run", user_id: "u1", task_id: "t1", start_time: hoursAgo(7) }];
    render(<ForgottenTimerPrompt />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Stop asks for the real end time, and saves only what was entered", async () => {
    const user = userEvent.setup();
    render(<ForgottenTimerPrompt />);
    await user.click(await screen.findByRole("button", { name: "Stop and enter the real end time" }));
    expect(await screen.findByRole("dialog", { name: "Enter the real time" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop timer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the real end time.");
    expect(mocks.update).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "Hours worked" }));
    await user.type(screen.getByLabelText("Hours"), "6");
    await user.click(screen.getByRole("button", { name: "Stop timer" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("run", expect.objectContaining({ duration_minutes: 360, end_time: expect.any(String), timer_note: expect.stringMatching(/^The timer ran 9h/) }), { base: expect.objectContaining({ id: "run" }) }));
  });
});
