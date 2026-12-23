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

import { confirmAction } from "@/components/ConfirmDialog";

/** Ask before sending, in the shared confirmation dialog. Resolves true only when the person confirms. */
export function confirmInvitation({ email, name, client, details = [] }) {
  return confirmAction({
    title: `Send an invitation to ${String(email || "").trim()}?`,
    description: `For ${client || "this client"}.`,
    details: [`Name: ${String(name || "").trim() || "Not given"}`, ...details.filter(Boolean)],
    confirmLabel: "Send invitation",
  });
}
