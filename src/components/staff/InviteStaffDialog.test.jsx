import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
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
    const onSave = renderDialog();
    await userEvent.type(screen.getByLabelText("Staff member name"), "Jo Mathew");
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Send an invitation to jo@agency.com?" });
    expect(confirm).toHaveTextContent("For the agency team.");
    expect(confirm).toHaveTextContent("Name: Jo Mathew");
    expect(confirm).toHaveTextContent("Access: Staff · Design");
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(within(confirm).getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ email: "jo@agency.com", full_name: "Jo Mathew" }));
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const onSave = renderDialog();
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});
