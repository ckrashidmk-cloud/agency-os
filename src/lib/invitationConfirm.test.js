import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NO_AUTOFILL, confirmInvitation } from "./invitationConfirm";

describe("confirmInvitation", () => {
  it("names the full email, the client and the person, and resolves true on Send invitation", async () => {
    const answer = confirmInvitation({ email: "  priya@acme.com ", name: "Priya Shah", client: "Acme Foods" });
    const dialog = await screen.findByRole("alertdialog", { name: "Send an invitation to priya@acme.com?" });
    expect(dialog).toHaveTextContent("For Acme Foods.");
    expect(dialog).toHaveTextContent("Name: Priya Shah");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send invitation" }));
    await expect(answer).resolves.toBe(true);
  });

  it("says when no name was given, adds any details, and resolves false on Cancel", async () => {
    const answer = confirmInvitation({ email: "jo@agency.com", name: " ", client: "the agency team", details: ["Access: Staff · Design"] });
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Name: Not given");
    expect(dialog).toHaveTextContent("Access: Staff · Design");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await expect(answer).resolves.toBe(false);
  });

  it("turns autofill off", () => {
    expect(NO_AUTOFILL.autoComplete).toBe("off");
    expect(NO_AUTOFILL["data-1p-ignore"]).toBe("true");
    expect(NO_AUTOFILL["data-lpignore"]).toBe("true");
  });
});
