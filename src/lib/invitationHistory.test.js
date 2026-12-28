import { describe, expect, it } from "vitest";
import { activeStaffEmails, customerAccountEmails, expiredStaffInvitations, splitInvitationHistory } from "./invitationHistory";
import { compareInvoicesForList } from "./invoices";

const invite = (id, email, status, created_at) => ({ id, email, status, created_at });

describe("invitation history", () => {
  it("revoked goes to history; expired and failed stay so they can be resent or revoked", () => {
    const list = [
      invite("1", "ravi@example.com", "revoked", "2026-12-01"),
      invite("2", "meera@example.com", "expired", "2026-12-02"),
      invite("3", "arun@example.com", "failed", "2026-12-03"),
      invite("4", "zara@example.com", "sent", "2026-12-04"),
    ];
    const { current, history } = splitInvitationHistory(list);
    expect(history.map((item) => item.id)).toEqual(["1"]);
    expect(current.map((item) => item.id)).toEqual(["2", "3", "4"]);
  });

  it("an expired or failed one replaced by a newer invitation or an active account goes to history", () => {
    const list = [
      invite("old", "Meera@Example.com", "expired", "2026-11-01"),
      invite("new", "meera@example.com", "sent", "2026-12-01"),
      invite("f", "arun@example.com", "failed", "2026-11-05"),
      // A newer one that was revoked does not replace it.
      invite("e", "zara@example.com", "expired", "2026-11-01"),
      invite("r", "zara@example.com", "revoked", "2026-12-01"),
    ];
    const { current, history } = splitInvitationHistory(list, (email) => email === "arun@example.com");
    expect(history.map((item) => item.id).sort()).toEqual(["f", "old", "r"]);
    expect(current.map((item) => item.id).sort()).toEqual(["e", "new"]);
  });

  it("the Dashboard count matches the list: only expired ones still shown", () => {
    const users = [{ id: "u1", email: "arun@example.com", status: "active" }];
    const active = activeStaffEmails(users, [{ id: "u1", membership_status: "active" }]);
    const list = [
      invite("a", "arun@example.com", "expired", "2026-11-01"),
      invite("b", "meera@example.com", "expired", "2026-11-01"),
      invite("c", "zara@example.com", "expired", "2026-11-01"),
      invite("d", "zara@example.com", "pending", "2026-12-01"),
    ];
    expect(expiredStaffInvitations(list, (email) => active.has(email)).map((item) => item.id)).toEqual(["b"]);
  });

  it("customer portal accounts count as accounts", () => {
    const list = [invite("x", "owner@kochifoods.in", "expired", "2026-11-01"), invite("y", "owner@kochifoods.in", "active", "2026-10-01")];
    const accounts = customerAccountEmails(list);
    expect(splitInvitationHistory(list, (email) => accounts.has(email)).history.map((item) => item.id)).toEqual(["x"]);
  });
});

describe("invoice list order", () => {
  it("drafts on top (newest first), then by number, newest first", () => {
    const invoices = [
      { id: "a", invoice_number: "INV/2025-26/0040", created_date: "2026-01-01" },
      { id: "b", invoice_number: "INV/2026-27/0002", created_date: "2026-05-01" },
      { id: "c", created_date: "2026-12-01" },
      { id: "d", invoice_number: "INV/2026-27/0010", created_date: "2026-04-01" },
      { id: "e", created_date: "2026-12-20" },
      { id: "f", invoice_number: "INV-7", created_date: "2025-01-01" },
    ];
    expect([...invoices].sort(compareInvoicesForList).map((item) => item.id)).toEqual(["e", "c", "d", "b", "a", "f"]);
  });
});
