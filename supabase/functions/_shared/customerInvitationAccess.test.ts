import { describe, it, expect } from "vitest";
import { ACTIVE_ACCOUNT_REQUIRED, CANNOT_ACCEPT, customerInvitationAccessError } from "./customerInvitationAccess";

describe("customerInvitationAccessError: accept", () => {
  it("lets a newly invited customer (pending user) accept", () => {
    expect(customerInvitationAccessError("accept", { role: "user", status: "pending" })).toBeNull();
  });

  it("lets an active customer accept", () => {
    expect(customerInvitationAccessError("accept", { role: "customer", status: "active" })).toBeNull();
  });

  it.each([
    ["missing profile", null],
    ["active staff", { role: "user", status: "active" }],
    ["inactive staff", { role: "user", status: "inactive" }],
    ["admin", { role: "admin", status: "active" }],
    ["pending admin", { role: "admin", status: "pending" }],
    ["inactive customer", { role: "customer", status: "inactive" }],
    ["pending customer", { role: "customer", status: "pending" }],
    ["unknown role", { role: "manager", status: "pending" }],
  ])("refuses a %s", (_label, profile) => {
    expect(customerInvitationAccessError("accept", profile)).toBe(CANNOT_ACCEPT);
  });
});

describe("customerInvitationAccessError: every other action", () => {
  it.each(["send", "resend", "list", "revoke"])("%s still needs an active account", (action) => {
    expect(customerInvitationAccessError(action, { role: "admin", status: "active" })).toBeNull();
    expect(customerInvitationAccessError(action, { role: "customer", status: "active" })).toBeNull();
    expect(customerInvitationAccessError(action, { role: "user", status: "pending" })).toBe(ACTIVE_ACCOUNT_REQUIRED);
    expect(customerInvitationAccessError(action, { role: "customer", status: "inactive" })).toBe(ACTIVE_ACCOUNT_REQUIRED);
    expect(customerInvitationAccessError(action, null)).toBe(ACTIVE_ACCOUNT_REQUIRED);
  });
});
