// The agency's bank details: the fields, and which ones print on a document.
// No database code here, so PDF builders and tests can use it freely. The values are
// stored by privateSettingsService, in the admin-only agency_private_settings table.

export const BANK_FIELDS = {
  india: [
    { key: "account_name", label: "Account name" },
    { key: "bank_name", label: "Bank" },
    { key: "account_number", label: "Account number" },
    { key: "ifsc", label: "IFSC" },
    { key: "branch", label: "Branch" },
  ],
  uae: [
    { key: "account_name", label: "Account name" },
    { key: "bank_name", label: "Bank" },
    { key: "account_number", label: "Account number" },
    { key: "iban", label: "IBAN" },
    { key: "swift", label: "SWIFT / BIC" },
    { key: "branch", label: "Branch" },
  ],
};

/** The flat form keys, for example india_ifsc and uae_iban. */
export const BANK_FORM_KEYS = Object.entries(BANK_FIELDS).flatMap(([region, fields]) => fields.map(({ key }) => `${region}_${key}`));
export const EMPTY_BANK_FORM = Object.fromEntries(BANK_FORM_KEYS.map((key) => [key, ""]));

export const BANK_FORM_LABELS = Object.fromEntries(Object.entries(BANK_FIELDS).flatMap(([region, fields]) =>
  fields.map(({ key, label }) => [`${region}_${key}`, `${region === "india" ? "India" : "UAE"} bank ${label}`])));

/** The bank details as labelled lines, without empty ones. */
export function bankLines(bank, region) {
  return BANK_FIELDS[region]
    .map(({ key, label }) => ({ label, value: String(bank?.[`${region}_${key}`] || "").trim() }))
    .filter((line) => line.value);
}
