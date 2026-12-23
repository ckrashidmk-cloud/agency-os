// Helpers for forms that save only what was changed, and never overwrite a newer
// value that was saved somewhere else (another page, tab or admin) in the meantime.

export function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The fields of `form` that differ from `baseline` (the values as last loaded or saved). */
export function changedFields(form, baseline, keys = Object.keys(form || {})) {
  const changes = {};
  for (const key of keys) {
    if (!sameValue(form?.[key], baseline?.[key])) changes[key] = form[key];
  }
  return changes;
}

export function hasChanges(form, baseline, keys) {
  return Object.keys(changedFields(form, baseline, keys)).length > 0;
}

/**
 * When newer stored values arrive while the form has edits, keep what the person
 * typed and take the newer value for every field they did not touch.
 */
export function rebaseForm(form, oldBaseline, newBaseline, keys = Object.keys(newBaseline || {})) {
  const next = { ...form };
  for (const key of keys) {
    if (sameValue(form?.[key], oldBaseline?.[key])) next[key] = newBaseline?.[key];
  }
  return next;
}

/** Thrown when a field being saved was changed elsewhere after this page loaded it. */
export class SaveConflictError extends Error {
  /** @param {{ key: string, label: string, value: unknown }[]} fields */
  constructor(fields) {
    const list = fields.map((field) => `${field.label} is now “${describe(field.value)}”`).join("; ");
    super(`Newer values were saved elsewhere since you opened this page: ${list}. Your changes are still here and nothing was saved. Check them, then Save again to keep yours.`);
    this.name = "SaveConflictError";
    this.fields = fields;
  }
}

function describe(value) {
  if (value === undefined || value === null || value === "") return "empty";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "object") return "changed";
  const text = String(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** The changed fields whose stored value moved on since `baseline` was loaded. */
export function findConflicts(changes, baseline, stored, labels = {}) {
  return Object.keys(changes)
    .filter((key) => !sameValue(stored?.[key], baseline?.[key]) && !sameValue(stored?.[key], changes[key]))
    .map((key) => ({ key, label: labels[key] || key, value: stored?.[key] }));
}

/**
 * Re-read the stored values, refuse if a changed field moved on elsewhere, then save
 * only the changes.
 * @param {object} options
 * @param {object} options.changes  Only the fields the person changed.
 * @param {object} options.baseline  The values this page loaded.
 * @param {() => Promise<object>} options.loadStored  Reads the stored values, in the same shape as baseline.
 * @param {(changes: object, stored: object) => Promise<any>} options.save
 * @param {Record<string, string>} [options.labels]  Field names for the message.
 */
export async function saveWithoutOverwriting({ changes, baseline, loadStored, save, labels }) {
  const stored = await loadStored();
  const conflicts = findConflicts(changes, baseline, stored, labels);
  if (conflicts.length) throw new SaveConflictError(conflicts);
  return save(changes, stored);
}
