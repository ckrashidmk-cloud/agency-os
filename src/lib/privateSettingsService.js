import { requireSupabase } from "@/lib/supabaseClient";
import { technicalError } from "@/lib/technicalError";
import { BANK_FIELDS, EMPTY_BANK_FORM } from "@/lib/bankDetails";

export { BANK_FIELDS, BANK_FORM_KEYS, BANK_FORM_LABELS, EMPTY_BANK_FORM, bankLines } from "@/lib/bankDetails";

// Bank details live in agency_private_settings, which only admins can read or change
// (see migration 20270104000000). Workspace settings are readable by all staff, so
// nothing here may be copied into them.

const TABLE = "agency_private_settings";

function toForm(row) {
  const form = { ...EMPTY_BANK_FORM };
  for (const [region, fields] of Object.entries(BANK_FIELDS)) {
    const stored = row?.[`bank_${region}`] || {};
    for (const { key } of fields) form[`${region}_${key}`] = String(stored[key] ?? "");
  }
  return form;
}

function toRow(form) {
  const row = {};
  for (const [region, fields] of Object.entries(BANK_FIELDS)) {
    row[`bank_${region}`] = Object.fromEntries(fields.map(({ key }) => [key, String(form[`${region}_${key}`] ?? "").trim()]));
  }
  return row;
}

/** The table is not there until the migration has been run. */
function isMissingTable(error) {
  return error?.code === "42P01" || error?.code === "PGRST205" || /agency_private_settings/i.test(error?.message || "") && /not find|does not exist/i.test(error?.message || "");
}

export const privateSettingsService = {
  /**
   * @returns {Promise<{ available: boolean, bank: Record<string, string> }>}
   *   available is false until the migration has been run.
   */
  async load() {
    const { data, error } = await requireSupabase().from(TABLE).select("bank_india,bank_uae").eq("id", true).maybeSingle();
    if (error) {
      if (isMissingTable(error)) return { available: false, bank: { ...EMPTY_BANK_FORM } };
      throw technicalError("Bank details could not be loaded. Try again.", error.message);
    }
    return { available: true, bank: toForm(data) };
  },

  /** Saves the whole bank form (stored values with this page's changes). */
  async save(bank) {
    const { data, error } = await requireSupabase().from(TABLE).upsert({ id: true, ...toRow(bank) }).select("bank_india,bank_uae").single();
    if (error) {
      if (isMissingTable(error)) throw technicalError("Bank details are not set up yet. Ask whoever manages the app's database to run the latest update.", error.message);
      throw technicalError("Bank details could not be saved. Try again.", error.message);
    }
    return toForm(data);
  },
};
