import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  updatePassword: vi.fn(),
  acceptInvitation: vi.fn(),
}));
vi.mock("@/lib/authService", () => ({ authService: { getSession: mocks.getSession, updatePassword: mocks.updatePassword } }));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: { acceptInvitation: mocks.acceptInvitation } }));

import AcceptCustomerInvitation from "./AcceptCustomerInvitation";

const originalLocation = window.location;
let assign;

async function submit() {
  render(<MemoryRouter><AcceptCustomerInvitation /></MemoryRouter>);
  await userEvent.type(await screen.findByLabelText("Password"), "Secret123!");
  await userEvent.type(screen.getByLabelText("Confirm password"), "Secret123!");
  await userEvent.click(screen.getByRole("button", { name: "Activate portal account" }));
}

describe("AcceptCustomerInvitation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assign = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, assign } });
    mocks.getSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.updatePassword.mockResolvedValue(undefined);
    mocks.acceptInvitation.mockResolvedValue({});
  });
  afterEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  });

  it("sets the password, accepts and opens the portal", async () => {
    await submit();
    expect(mocks.updatePassword).toHaveBeenCalledWith("Secret123!");
    expect(mocks.acceptInvitation).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/portal/jobs");
  });

  it("carries on to accept when the password is already set (same_password)", async () => {
    mocks.updatePassword.mockRejectedValue(Object.assign(new Error("New password should be different from the old password."), { code: "same_password" }));
    await submit();
    expect(mocks.acceptInvitation).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/portal/jobs");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows any other password error and does not accept", async () => {
    mocks.updatePassword.mockRejectedValue(Object.assign(new Error("Password is too weak."), { code: "weak_password" }));
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Password is too weak.");
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows an accept error from the server", async () => {
    mocks.acceptInvitation.mockRejectedValue(new Error("This customer invitation is missing, revoked, or expired."));
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("missing, revoked, or expired");
    expect(assign).not.toHaveBeenCalled();
  });
});
