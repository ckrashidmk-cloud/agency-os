import { describe, it, expect } from "vitest";
import { NO_AUTOFILL, invitationConfirmMessage } from "./invitationConfirm";

describe("invitationConfirmMessage", () => {
  it("names the full email, the client and the person", () => {
    expect(invitationConfirmMessage({ email: "  priya@acme.com ", name: "Priya Shah", client: "Acme Foods" }))
      .toBe("Send an invitation to priya@acme.com for Acme Foods?\n\nName: Priya Shah");
  });

  it("says when no name was given and adds any details", () => {
    expect(invitationConfirmMessage({ email: "jo@agency.com", name: " ", client: "the agency team", details: ["Access: Staff · Design"] }))
      .toBe("Send an invitation to jo@agency.com for the agency team?\n\nName: Not given\nAccess: Staff · Design");
  });

  it("turns autofill off", () => {
    expect(NO_AUTOFILL.autoComplete).toBe("off");
    expect(NO_AUTOFILL["data-1p-ignore"]).toBe("true");
    expect(NO_AUTOFILL["data-lpignore"]).toBe("true");
  });
});
