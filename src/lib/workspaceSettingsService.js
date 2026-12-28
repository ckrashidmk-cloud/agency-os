import { db } from "@/lib/dataClient";
import { requireSupabase } from "@/lib/supabaseClient";

/**
 * The workspace has one settings record. If duplicates exist, the oldest one is used,
 * matching the `order by created_at limit 1` lookups in the database functions.
 */
export async function loadWorkspaceSettings() {
  const { data, error } = await requireSupabase()
    .from("agency_records")
    .select("record_id,payload")
    .eq("entity", "WorkspaceSettings")
    .order("created_at", { ascending: true })
    .order("record_id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? { ...data.payload, id: data.record_id } : null;
}

/** Looks the record up again before saving so that no page creates a duplicate. */
export async function saveWorkspaceSettings(changes) {
  const current = await loadWorkspaceSettings();
  return current
    ? db.entities.WorkspaceSettings.update(current.id, changes)
    : db.entities.WorkspaceSettings.create(changes);
}

/** Branding fields a customer may see: nothing else ever reaches the portal. */
export const PORTAL_BRANDING_FIELDS = ["workspace_name", "logo_url", "primary_hex", "secondary_hex", "accent_hex"];
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * The workspace name, logo and colours for an active customer (portal_branding()
 * in the database). Anything else in the answer is dropped, and colours must be
 * plain hex codes. Null when the function is missing or refuses.
 */
export async function loadPortalBranding() {
  const { data, error } = await requireSupabase().rpc("portal_branding");
  if (error) throw error;
  if (!data || typeof data !== "object") return null;
  const branding = {};
  PORTAL_BRANDING_FIELDS.forEach((field) => {
    const value = typeof data[field] === "string" ? data[field].trim() : "";
    if (!value) return;
    if (field.endsWith("_hex") && !HEX.test(value)) return;
    if (field === "logo_url" && !/^https:\/\//i.test(value)) return;
    branding[field] = value;
  });
  return branding;
}
