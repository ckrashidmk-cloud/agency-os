import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/notifications", async (original) => ({
  ...(await original()),
  notificationService: { loadOffKinds: (...args) => mocks.load(...args), saveOffKinds: (...args) => mocks.save(...args) },
}));

import NotificationSettingsPanel from "./NotificationSettingsPanel";

beforeEach(() => {
  mocks.load.mockReset().mockResolvedValue(["task_priority_changed"]);
  mocks.save.mockReset().mockResolvedValue();
});

describe("notification settings", () => {
  it("staff see their types only, with saved ones off; switching saves at once", async () => {
    const user = userEvent.setup();
    render(<NotificationSettingsPanel user={{ id: "staff-1", role: "user" }} />);
    const priority = await screen.findByRole("switch", { name: "Your task's priority changes" });
    expect(priority).not.toBeChecked();
    expect(screen.queryByRole("switch", { name: "A client accepts a quote" })).toBeNull();
    await user.click(screen.getByRole("switch", { name: "A task is assigned to you" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith("staff-1", ["task_priority_changed", "task_assigned"]));
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("a failed save puts the switch back and says so", async () => {
    mocks.save.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<NotificationSettingsPanel user={{ id: "cust-1", role: "customer" }} />);
    const quote = await screen.findByRole("switch", { name: "Your quote is ready" });
    await user.click(quote);
    expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
    expect(quote).toBeChecked();
  });
});
