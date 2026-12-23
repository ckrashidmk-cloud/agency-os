import { describe, it, expect } from "vitest";
import { describeInvitation, getStaffStatus, staffStatusLabel } from "./staffStatus";

const verified = "2026-12-01T10:00:00Z";

describe("getStaffStatus", () => {
  it("uses the membership status before invitation_status", () => {
    // Mark active / Mark inactive must win over a stale invitation_status.
    expect(getStaffStatus({ membership_status: "active", invitation_status: "pending" })).toBe("active");
    expect(getStaffStatus({ status: "inactive", invitation_status: "pending" })).toBe("inactive");
    expect(getStaffStatus({ status: "active", invitation_status: "pending" })).toBe("active");
  });

  it("trusts the server membership status over the directory record", () => {
    expect(getStaffStatus({ status: "active", membership_status: "pending", email_confirmed_at: verified })).toBe("needs_activation");
  });

  it("separates verified-but-pending from never-verified", () => {
    expect(getStaffStatus({ membership_status: "pending", email_confirmed_at: verified })).toBe("needs_activation");
    expect(getStaffStatus({ membership_status: "pending", email_confirmed_at: null })).toBe("pending");
    expect(getStaffStatus({ status: "invited" })).toBe("pending");
  });

  it("keeps on-leave and older records without a status", () => {
    expect(getStaffStatus({ status: "active", employment_status: "on_leave" })).toBe("on_leave");
    expect(getStaffStatus({})).toBe("active");
    expect(getStaffStatus({ data: { status: "inactive" } })).toBe("inactive");
  });

  it("labels each status", () => {
    expect(staffStatusLabel("needs_activation")).toBe("Needs activation");
    expect(staffStatusLabel("pending")).toBe("Pending invitation");
    expect(staffStatusLabel("on_leave")).toBe("On leave");
  });
});

describe("describeInvitation", () => {
  const expired = { id: "i1", email: "asha@example.com", status: "expired" };

  it("shows Account active only when the membership is active", () => {
    const member = { membership_status: "active", email_confirmed_at: verified };
    expect(describeInvitation(expired, member)).toEqual({ badge: "active", label: "Account active", actions: ["password_reset"] });
  });

  it("shows Needs activation with Activate for verified but pending accounts", () => {
    const member = { membership_status: "pending", email_confirmed_at: verified };
    expect(describeInvitation(expired, member)).toEqual({ badge: "needs_activation", label: "Needs activation", actions: ["activate"] });
  });

  it("keeps Expired with Resend for people who never verified", () => {
    const member = { membership_status: "pending", email_confirmed_at: null };
    expect(describeInvitation(expired, member)).toEqual({ badge: "expired", label: "Expired", actions: ["resend", "revoke"] });
    expect(describeInvitation(expired, undefined).label).toBe("Expired");
  });

  it("offers nothing for a deactivated account or a revoked invitation", () => {
    expect(describeInvitation(expired, { membership_status: "inactive", email_confirmed_at: verified }))
      .toEqual({ badge: "inactive", label: "Account inactive", actions: [] });
    expect(describeInvitation({ ...expired, status: "revoked" }, { membership_status: "active", email_confirmed_at: verified }))
      .toEqual({ badge: "revoked", label: "Revoked", actions: [] });
  });
});
