import { getStaffStatus, normalizeEmail, profileOf } from "@/lib/staffStatus";

/**
 * Whether an invitation belongs under "Show history" instead of the main list.
 * - Revoked: always history.
 * - Expired or failed: shown, so the admin can resend or revoke it, unless the
 *   same email already has a newer invitation (not revoked) or an active account.
 * - Everything else (pending, sent, accepted, active): shown.
 * The Dashboard's expired count uses the same rule, so it matches the list.
 *
 * @param {object} invitation
 * @param {object[]} all every invitation in the same list
 * @param {(email: string) => boolean} [hasActiveAccount]
 */
export function inInvitationHistory(invitation, all = [], hasActiveAccount = () => false) {
  if (invitation?.status === "revoked") return true;
  if (!["expired", "failed"].includes(invitation?.status)) return false;
  const email = normalizeEmail(invitation.email);
  if (email && hasActiveAccount(email)) return true;
  const created = String(invitation.created_at || "");
  return all.some((other) => other !== invitation
    && other.id !== invitation.id
    && other.status !== "revoked"
    && normalizeEmail(other.email) === email
    && String(other.created_at || "") > created);
}

/** Split a list into what is shown and what is in history. */
export function splitInvitationHistory(invitations = [], hasActiveAccount) {
  const current = [];
  const history = [];
  invitations.forEach((invitation) => {
    (inInvitationHistory(invitation, invitations, hasActiveAccount) ? history : current).push(invitation);
  });
  return { current, history };
}

/** Customer invitations list portal accounts too: an "active" or "accepted" row is an account. */
export function customerAccountEmails(invitations = []) {
  return new Set(invitations
    .filter((invitation) => ["active", "accepted"].includes(invitation.status))
    .map((invitation) => normalizeEmail(invitation.email)));
}

/**
 * Emails with an active staff account (active or on leave). `users` are User
 * records merged with the member details, as on the Staff page; a verified
 * account wins over an unverified one with the same email.
 */
export function activeStaffEmails(users = [], memberDetails = []) {
  const detailById = Object.fromEntries((memberDetails || []).map((member) => [member.id, member]));
  const byEmail = {};
  (users || []).forEach((user) => {
    const member = { ...user, ...(detailById[user.id] || {}) };
    const email = normalizeEmail(profileOf(member).email || member.email);
    if (email && (!byEmail[email] || member.email_confirmed_at)) byEmail[email] = member;
  });
  return new Set(Object.entries(byEmail)
    .filter(([, member]) => ["active", "on_leave"].includes(getStaffStatus(member)))
    .map(([email]) => email));
}

/** Expired staff invitations still shown (not in history): the Dashboard count. */
export function expiredStaffInvitations(invitations = [], hasActiveAccount) {
  return splitInvitationHistory(invitations, hasActiveAccount).current.filter((invitation) => invitation.status === "expired");
}
