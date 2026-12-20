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
