// Shared by every screen that sends a staff or customer invitation.

/** Props that stop browsers and password managers filling invitation fields. */
export const NO_AUTOFILL = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-form-type": "other",
};

/** "Send an invitation to [email] for [client]?" followed by the name and any details. */
export function invitationConfirmMessage({ email, name, client, details = [] }) {
  return [
    `Send an invitation to ${String(email || "").trim()} for ${client || "this client"}?`,
    "",
    `Name: ${String(name || "").trim() || "Not given"}`,
    ...details.filter(Boolean),
  ].join("\n");
}

/** Ask before sending. Returns true only when the person confirms. */
export function confirmInvitation(options) {
  return window.confirm(invitationConfirmMessage(options));
}
