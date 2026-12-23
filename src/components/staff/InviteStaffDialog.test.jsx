import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InviteStaffDialog from "./InviteStaffDialog";

function renderDialog() {
  const onSave = vi.fn().mockResolvedValue({ email: "jo@agency.com" });
  render(<InviteStaffDialog open onOpenChange={vi.fn()} onSave={onSave} departments={["Design"]} defaultDepartment="Design" />);
  return onSave;
}

describe("InviteStaffDialog", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("turns autofill off on the name and email fields", () => {
    renderDialog();
    expect(screen.getByLabelText("Staff member name")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Email *")).toHaveAttribute("autocomplete", "off");
  });

  it("asks before sending, with the full email, name and access", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onSave = renderDialog();
    await userEvent.type(screen.getByLabelText("Staff member name"), "Jo Mathew");
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    expect(confirm).toHaveBeenCalledWith("Send an invitation to jo@agency.com for the agency team?\n\nName: Jo Mathew\nAccess: Staff · Design");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ email: "jo@agency.com", full_name: "Jo Mathew" }));
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const onSave = renderDialog();
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    expect(onSave).not.toHaveBeenCalled();
  });
});
