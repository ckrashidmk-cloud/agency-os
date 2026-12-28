import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { IncentiveTarget } = vi.hoisted(() => ({ IncentiveTarget: { create: vi.fn(), update: vi.fn() } }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { IncentiveTarget } } }));

import TargetDialog from "./TargetDialog";

const users = [{ id: "u1", full_name: "Asha Nair" }, { id: "u2", email: "ravi@example.com" }];

function setup(props = {}) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  render(<TargetDialog open onOpenChange={onOpenChange} onSaved={onSaved} users={users} currentMonth="2026-12" {...props} />);
  return { onOpenChange, onSaved, user: userEvent.setup() };
}

describe("TargetDialog", () => {
  beforeEach(() => {
    window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
    IncentiveTarget.create.mockImplementation(async (data) => ({ id: "t-new", ...data }));
    IncentiveTarget.update.mockImplementation(async (id, data) => ({ id, ...data }));
  });

  it("creates a staff target with target_type, month and milestone rewards", async () => {
    const { user, onSaved, onOpenChange } = setup({ defaultType: "user" });
    await user.click(screen.getByRole("combobox", { name: "Staff Member" }));
    await user.click(await screen.findByRole("option", { name: "Asha Nair" }));
    await user.type(screen.getByLabelText("Task Target (tasks completed) *"), "20");
    await user.type(screen.getByLabelText("80% Reward (₹)"), "1000");
    await user.type(screen.getByLabelText("100% Reward (₹)"), "2500");
    await user.type(screen.getByLabelText("120% Reward (₹)"), "4000");
    await user.click(screen.getByRole("button", { name: "Create Target" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(IncentiveTarget.create).toHaveBeenCalledWith({
      target_type: "user", month: "2026-12", user_id: "u1", target_tasks: 20,
      milestone_80_reward: 1000, milestone_100_reward: 2500, milestone_120_reward: 4000,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a company revenue target", async () => {
    const { user, onSaved } = setup({ defaultType: "company" });
    expect(screen.queryByRole("combobox", { name: "Staff Member" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Revenue Target (₹) *"), "500000");
    await user.click(screen.getByRole("button", { name: "Create Target" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(IncentiveTarget.create).toHaveBeenCalledWith({ target_type: "company", month: "2026-12", user_id: null, target_revenue: 500000 });
  });

  it("edits an older record saved as period/bonus_N and writes month/milestone_N_reward", async () => {
    const editTarget = { id: "t1", user_id: "u2", period: "2026-11", target_tasks: 10, bonus_80: 100, bonus_100: 200, bonus_120: 300 };
    const { user, onSaved } = setup({ editTarget, defaultType: "user" });
    expect(screen.getByLabelText("Month *")).toHaveValue("2026-11");
    expect(screen.getByLabelText("100% Reward (₹)")).toHaveValue(200);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(IncentiveTarget.update).toHaveBeenCalledWith("t1", {
      target_type: "user", month: "2026-11", user_id: "u2", target_tasks: 10,
      milestone_80_reward: 100, milestone_100_reward: 200, milestone_120_reward: 300,
    }, { base: expect.objectContaining({ id: "t1" }) });
  });

  it("keeps the form open and shows the error when saving fails", async () => {
    IncentiveTarget.update.mockRejectedValue(new Error("new row violates row-level security policy"));
    const { user, onSaved, onOpenChange } = setup({ editTarget: { id: "t1", target_type: "company", month: "2026-12", target_revenue: 1 } });
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("row-level security");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
