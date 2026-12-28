import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const email = vi.hoisted(() => ({ status: { senderDomainVerified: true } }));
vi.mock("@/lib/emailSettingsService", () => ({ emailSettingsService: { load: async () => ({ status: email.status }) } }));

import InviteStaffDialog from "./InviteStaffDialog";

function renderDialog() {
  const onSave = vi.fn().mockResolvedValue({ email: "jo@agency.com" });
  render(<InviteStaffDialog open onOpenChange={vi.fn()} onSave={onSave} departments={["Design"]} defaultDepartment="Design" />);
  return onSave;
}

describe("InviteStaffDialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    email.status = { senderDomainVerified: true };
  });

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

  it("warns before sending when the sender domain is not verified", async () => {
    email.status = { senderDomainVerified: false };
    const onSave = renderDialog();
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    const warning = await screen.findByRole("alertdialog", { name: "The sender domain is not verified" });
    expect(warning).toHaveTextContent("may go to spam or not arrive");
    await userEvent.click(within(warning).getByRole("button", { name: "Cancel" }));
    expect(onSave).not.toHaveBeenCalled();
    // Sending anyway goes on to the usual confirmation.
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "The sender domain is not verified" })).getByRole("button", { name: "Send anyway" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Send an invitation to jo@agency.com?" })).getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
  });

  it("does not warn when the email check cannot be made", async () => {
    email.status = undefined;
    renderDialog();
    await userEvent.type(screen.getByLabelText("Email *"), "jo@agency.com");
    await userEvent.click(screen.getByRole("button", { name: "Send Invitation" }));
    expect(await screen.findByRole("alertdialog", { name: "Send an invitation to jo@agency.com?" })).toBeInTheDocument();
  });
});
