// The Settings page's groups and sections. Each section has its own address,
// /settings/<id>, so a refresh or a shared link keeps the place.

export const SETTINGS_GROUPS = [
  {
    label: "My account",
    sections: [
      { id: "profile", label: "Profile" },
      { id: "security", label: "Security" },
      { id: "notifications", label: "Notifications" },
    ],
  },
  {
    label: "Agency",
    adminOnly: true,
    sections: [
      { id: "business", label: "Business details" },
      { id: "region", label: "Region and currency" },
      { id: "proposal-terms", label: "Proposal terms" },
      { id: "invoices", label: "Invoices" },
    ],
  },
  {
    label: "App",
    adminOnly: true,
    sections: [
      { id: "modules", label: "Modules" },
      { id: "workflows", label: "Workflows" },
    ],
  },
  {
    label: "Access",
    adminOnly: true,
    sections: [
      { id: "team-access", label: "Team access" },
      { id: "sign-in", label: "Sign-in" },
    ],
  },
  {
    label: "Email",
    adminOnly: true,
    sections: [
      { id: "email-sender", label: "Sender" },
      { id: "email-templates", label: "Templates" },
      { id: "email-activity", label: "Activity" },
    ],
  },
  {
    label: "Advanced",
    adminOnly: true,
    sections: [
      { id: "integrations", label: "Integrations" },
      { id: "files", label: "Files" },
      { id: "backup", label: "Backup" },
      { id: "import", label: "Import old records" },
    ],
  },
];

// Names the page used before it had addresses (its old tab names), so any saved
// link or bookmark with them still opens the right place.
export const LEGACY_SECTION_IDS = {
  "user-settings": "profile",
  general: "business",
  access: "team-access",
  authentication: "sign-in",
  email: "email-sender",
};

/** The groups and sections this person may open. */
export function visibleSettingsGroups(isAdmin) {
  return SETTINGS_GROUPS.filter((group) => isAdmin || !group.adminOnly);
}

export function defaultSettingsSection(isAdmin) {
  return isAdmin ? "business" : "profile";
}

/**
 * The section to show for an address: a known id this person may open, an old
 * tab name mapped to its new id, or the default.
 * @returns {{ id: string, redirect: boolean }} redirect is true when the address should change.
 */
export function resolveSettingsSection(requested, isAdmin) {
  const allowed = visibleSettingsGroups(isAdmin).flatMap((group) => group.sections.map((section) => section.id));
  const id = LEGACY_SECTION_IDS[requested] || requested;
  if (id && allowed.includes(id)) return { id, redirect: id !== requested };
  return { id: defaultSettingsSection(isAdmin), redirect: true };
}

export function settingsSection(id) {
  for (const group of SETTINGS_GROUPS) {
    const section = group.sections.find((item) => item.id === id);
    if (section) return { ...section, group: group.label };
  }
  return null;
}
