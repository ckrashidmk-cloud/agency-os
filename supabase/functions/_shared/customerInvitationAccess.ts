// Who may call manage-customer-invitation, before any action-specific checks.
//
// "accept" is called by a newly invited customer: their profile is still role "user",
// status "pending" until the accept step itself turns it into an active customer.
// An already active customer may also accept. Everyone else is refused, including
// inactive accounts, staff, admins and missing profiles.
// Every other action keeps the original rule: an active workspace account.

export const ACTIVE_ACCOUNT_REQUIRED = "An active workspace account is required.";
export const CANNOT_ACCEPT = "This account cannot accept a customer invitation. Sign in with the invited email address, or ask the agency to send a new invitation.";

type Profile = { role?: string | null; status?: string | null } | null | undefined;

/** Returns the 403 message for this caller and action, or null when they may continue. */
export function customerInvitationAccessError(action: string, profile: Profile): string | null {
  if (action === "accept") {
    const newlyInvited = profile?.role === "user" && profile?.status === "pending";
    const activeCustomer = profile?.role === "customer" && profile?.status === "active";
    return newlyInvited || activeCustomer ? null : CANNOT_ACCEPT;
  }
  return !profile || profile.status !== "active" ? ACTIVE_ACCOUNT_REQUIRED : null;
}
