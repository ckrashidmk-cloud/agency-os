// Staff account status, worked out the same way the server decides who may sign in.
//
// `member` is a User directory record merged with list-members details
// (`email_confirmed_at`, and `membership_status` = agency_profiles.status).

export function profileOf(member) {
  return { ...member, ...(member?.data || {}) };
}

export const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

/**
 * One of: "active", "on_leave", "inactive", "needs_activation", "pending".
 * The membership status is checked first, so Mark active / Mark inactive take
 * effect even when the record still carries invitation_status "pending".
 */
export function getStaffStatus(member) {
  const profile = profileOf(member);
  const membership = member?.membership_status || profile.status;
  if (membership === "inactive") return "inactive";
  if (membership === "active") return profile.employment_status === "on_leave" ? "on_leave" : "active";
  const awaitingActivation = membership === "pending" || membership === "invited" || profile.invitation_status === "pending";
  if (awaitingActivation) return member?.email_confirmed_at ? "needs_activation" : "pending";
  // Older records with no status at all were treated as active.
  return profile.employment_status === "on_leave" ? "on_leave" : profile.employment_status === "inactive" ? "inactive" : "active";
}

export const STAFF_STATUS_LABELS = {
  active: "Active",
  on_leave: "On leave",
  inactive: "Inactive",
  needs_activation: "Needs activation",
  pending: "Pending invitation",
};

export function staffStatusLabel(status) {
  return STAFF_STATUS_LABELS[status] || status;
}

const INVITATION_LABELS = {
  pending: "Pending invitation",
  sent: "Invitation sent",
  accepted: "Active",
  expired: "Expired",
  failed: "Invitation failed",
  revoked: "Revoked",
};

/**
 * What the invitations table shows for one invitation, given the staff member
 * (if any) with the same email. `actions` lists the buttons to offer.
 */
export function describeInvitation(invitation, member) {
  const open = !["accepted", "revoked"].includes(invitation.status);
  const verified = Boolean(member?.email_confirmed_at);
  if (invitation.status !== "revoked" && member && verified) {
    const status = getStaffStatus(member);
    if (status === "active" || status === "on_leave") {
      return { badge: "active", label: "Account active", actions: ["password_reset"] };
    }
    if (status === "needs_activation") {
      return { badge: "needs_activation", label: "Needs activation", actions: ["activate"] };
    }
    if (status === "inactive") {
      return { badge: "inactive", label: "Account inactive", actions: [] };
    }
  }
  return {
    badge: invitation.status === "accepted" ? "active" : invitation.status,
    label: INVITATION_LABELS[invitation.status] || invitation.status,
    actions: open ? ["resend", "revoke"] : [],
  };
}
