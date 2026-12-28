// Lists the whole workspace shares: saved in the workspace settings, so every
// admin and staff member sees the same ones. Only admins add or remove (the
// database already allows only admins to change workspace settings). They used
// to be saved in one browser; an admin can import those once.
import { useCallback } from "react";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { loadWorkspaceSettings } from "@/lib/workspaceSettingsService";

export const SHARED_LISTS = {
  theme_presets: { field: "custom_theme_presets", browserKey: "__agency_os_custom_presets__", label: "theme presets" },
  industries: { field: "custom_industries", browserKey: "__agency_os_custom_industries__", label: "industries" },
  budget_types: { field: "custom_budget_types", browserKey: "__agency_os_custom_budget_types__", label: "budget types" },
  expense_categories: { field: "custom_expense_categories", browserKey: "__agency_os_custom_expense_categories__", label: "expense categories" },
};

const isPreset = (item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.label === "string";
const isText = (item) => typeof item === "string" && item.trim() !== "";

/** Keep only well-formed items, without repeats (names compared without case). */
export function cleanList(name, list) {
  if (!Array.isArray(list)) return [];
  const valid = name === "theme_presets" ? isPreset : isText;
  const seen = new Set();
  const result = [];
  list.forEach((item) => {
    if (!valid(item)) return;
    const value = name === "theme_presets" ? item : item.trim().replace(/\s+/g, " ");
    const key = name === "theme_presets" ? `id:${item.id}` : value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(value);
  });
  return result;
}

const sameItem = (name, a, b) => (name === "theme_presets" ? a.id === b.id || a.label.trim().toLowerCase() === b.label.trim().toLowerCase() : a.toLowerCase() === b.toLowerCase());

/** The list saved in the workspace settings. */
export const sharedList = (settings, name) => cleanList(name, settings?.[SHARED_LISTS[name].field]);

/** The list saved in this browser before lists were shared. */
export function browserList(name) {
  try {
    return cleanList(name, JSON.parse(window.localStorage.getItem(SHARED_LISTS[name].browserKey) || "[]"));
  } catch {
    return [];
  }
}

/** Items saved in this browser that the workspace does not have yet, per list. */
export function browserOnlyItems(settings) {
  const result = {};
  Object.keys(SHARED_LISTS).forEach((name) => {
    const shared = sharedList(settings, name);
    const extra = browserList(name).filter((item) => !shared.some((existing) => sameItem(name, existing, item)));
    if (extra.length) result[name] = extra;
  });
  return result;
}

/** Add items to a list, skipping ones it has. */
export const mergeList = (name, list, items) => cleanList(name, [...list, ...items.filter((item) => !list.some((existing) => sameItem(name, existing, item)))]);

/**
 * Save changes to shared lists. Each list is read again first, so two admins
 * adding at the same moment both keep theirs.
 */
export async function saveSharedLists(saveSettings, change) {
  const stored = (await loadWorkspaceSettings()) || {};
  const changes = {};
  Object.entries(change).forEach(([name, update]) => {
    changes[SHARED_LISTS[name].field] = cleanList(name, update(sharedList(stored, name)));
  });
  return saveSettings(changes);
}

/** Import everything saved in this browser; the browser copies are then removed. */
export async function importBrowserLists(saveSettings, settings) {
  const extra = browserOnlyItems(settings);
  const names = Object.keys(extra);
  if (names.length) {
    await saveSharedLists(saveSettings, Object.fromEntries(names.map((name) => [name, (list) => mergeList(name, list, extra[name])])));
  }
  Object.values(SHARED_LISTS).forEach(({ browserKey }) => {
    try { window.localStorage.removeItem(browserKey); } catch { /* private mode */ }
  });
  return names.reduce((sum, name) => sum + extra[name].length, 0);
}

/** One shared list for a form: its items, whether this person may change it, and add/remove. */
export function useSharedList(name) {
  const { user } = useAuth();
  const { settings, saveSettings } = useWorkspaceSettings();
  const canEdit = user?.role === "admin";
  const add = useCallback(async (item) => {
    if (!canEdit) throw new Error("Only an administrator can add to this list.");
    await saveSharedLists(saveSettings, { [name]: (list) => mergeList(name, list, [item]) });
  }, [canEdit, name, saveSettings]);
  const remove = useCallback(async (item) => {
    if (!canEdit) throw new Error("Only an administrator can remove from this list.");
    await saveSharedLists(saveSettings, { [name]: (list) => list.filter((existing) => !sameItem(name, existing, item)) });
  }, [canEdit, name, saveSettings]);
  return { items: sharedList(settings, name), canEdit, add, remove };
}
