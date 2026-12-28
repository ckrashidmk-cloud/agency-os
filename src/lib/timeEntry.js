// Adding and editing a finished time entry: task, staff member, date, start, end,
// hours, billable and note. Start, end and hours always match: changing the start
// or end works out the hours, changing the hours moves the end.
// Times are entered in the browser's own time, as the timer and manual entry do.
import { formatDuration } from "@/lib/format";

export const MAX_ENTRY_MINUTES = 24 * 60;
export const CONFIRM_ENTRY_MINUTES = 12 * 60;
// A reason is needed when one of these changes.
export const REASON_FIELDS = ["duration_minutes", "date", "task_id", "user_id"];
const TRACKED_FIELDS = ["task_id", "user_id", "date", "start_time", "end_time", "duration_minutes", "is_billable", "description"];

const pad = (n) => String(n).padStart(2, "0");
const localDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const localTime = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const at = (date, time) => new Date(`${date}T${time}:00`);
const validTime = (value) => /^\d{2}:\d{2}$/.test(value || "");

/** The form for an entry, or for a new one (09:00 to 10:00 today, for this person). */
export function entryForm(log, { userId = "", today = localDate(new Date()), billable = true } = {}) {
  if (!log) return { task_id: "", user_id: userId, date: today, start: "09:00", end: "10:00", hours: "1", minutes: "0", billable, description: "" };
  const start = log.start_time ? new Date(log.start_time) : at(log.date || today, "09:00");
  const minutes = Math.round(Number(log.duration_minutes) || 0);
  const end = log.end_time ? new Date(log.end_time) : new Date(start.getTime() + minutes * 60000);
  return {
    task_id: log.task_id || "",
    user_id: log.user_id || userId,
    date: log.date || localDate(start),
    start: localTime(start),
    end: localTime(end),
    hours: String(Math.floor(minutes / 60)),
    minutes: String(minutes % 60),
    billable: log.is_billable !== false,
    description: log.description || "",
  };
}

const formMinutes = (form) => (Number(form.hours) || 0) * 60 + (Number(form.minutes) || 0);

/** Start or end changed: work out the hours. An end before the start gives a negative value, refused on save. */
export function withTimesChanged(form) {
  if (!validTime(form.start) || !validTime(form.end) || !form.date) return form;
  const minutes = Math.round((at(form.date, form.end) - at(form.date, form.start)) / 60000);
  if (minutes < 0) return { ...form, hours: "0", minutes: "0", endBeforeStart: true };
  return { ...form, hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60), endBeforeStart: false };
}

/** Hours changed: move the end time. Past midnight it is on the next day. */
export function withHoursChanged(form) {
  if (!validTime(form.start) || !form.date) return form;
  const end = new Date(at(form.date, form.start).getTime() + Math.round(formMinutes(form)) * 60000);
  return { ...form, end: localTime(end), endBeforeStart: false };
}

/** The saved start and end, from the form. */
export function entryTimes(form) {
  const start = at(form.date, form.start);
  const minutes = Math.round(formMinutes(form));
  return { start, end: new Date(start.getTime() + minutes * 60000), minutes };
}

/** True when the end is on the day after the date (hours past midnight). */
export const endsNextDay = (form) => {
  if (!validTime(form.start) || !form.date) return false;
  const { end } = entryTimes(form);
  return !Number.isNaN(end.getTime()) && localDate(end) !== form.date;
};

/** What is wrong with the form, or "". */
export function entryProblem(form, now = new Date()) {
  if (!form.task_id) return "Choose a task.";
  if (!form.user_id) return "Choose the staff member.";
  if (!form.date || Number.isNaN(at(form.date, "00:00").getTime())) return "Enter the date.";
  if (form.date > localDate(now)) return "The date cannot be in the future.";
  if (!validTime(form.start)) return "Enter the start time.";
  if (form.endBeforeStart) return "The end time is before the start.";
  const { end, minutes } = entryTimes(form);
  if (!(minutes > 0)) return "Enter more than 0 minutes.";
  if (minutes > MAX_ENTRY_MINUTES) return `One entry can be at most 24 hours. Split longer work into one entry per day (this is ${formatDuration(minutes)}).`;
  if (end > now) return "The end time cannot be in the future.";
  return "";
}

/** The fields saved for this form. */
export function entryPatch(form) {
  const { start, end, minutes } = entryTimes(form);
  // While a date or time is half typed there is nothing to save yet.
  const iso = (date) => (Number.isNaN(date.getTime()) ? null : date.toISOString());
  return {
    task_id: form.task_id,
    user_id: form.user_id,
    date: form.date,
    start_time: iso(start),
    end_time: iso(end),
    duration_minutes: minutes,
    is_billable: Boolean(form.billable),
    description: String(form.description || "").trim(),
  };
}

const toMinute = (value) => Math.floor(new Date(value).getTime() / 60000);
const sameMoment = (a, b) => Boolean(a) && Boolean(b) && toMinute(a) === toMinute(b);

/**
 * The form works in whole minutes. A timer's start and end have seconds: when the
 * person did not change them (same minute, same hours), keep the saved values, so
 * an edit of the note does not also "change" the times.
 */
export function keepUnchangedTimes(log, patch) {
  if (!log) return patch;
  const next = { ...patch };
  if (log.start_time && sameMoment(log.start_time, patch.start_time)) {
    next.start_time = log.start_time;
    if (Math.round(Number(log.duration_minutes) || 0) === patch.duration_minutes && log.end_time) next.end_time = log.end_time;
  }
  return next;
}

/** What the edit changes, field by field, with the old and the new value. */
export function entryChanges(log, patch) {
  // Older entries may have no date: it is the start's day.
  const saved = { ...log, date: log.date || (log.start_time ? localDate(new Date(log.start_time)) : null) };
  return TRACKED_FIELDS.filter((field) => {
    const before = field === "is_billable" ? saved[field] !== false : saved[field] ?? (field === "description" ? "" : null);
    const after = patch[field];
    if (field.endsWith("_time")) return !sameMoment(before, after);
    if (field === "duration_minutes") return Math.round(Number(before) || 0) !== after;
    return before !== after;
  }).map((field) => ({ field, from: field === "is_billable" ? saved[field] !== false : saved[field] ?? null, to: patch[field] }));
}

export const needsReason = (changes) => changes.some((change) => REASON_FIELDS.includes(change.field));

/** One history line: kept on the entry with the earlier "Change hours" edits. */
export function historyEntry(log, changes, { reason = "", by = "" } = {}, now = new Date()) {
  const entry = { at: now.toISOString(), by, reason: String(reason).trim().slice(0, 300), changes };
  const hours = changes.find((change) => change.field === "duration_minutes");
  if (hours) Object.assign(entry, { from_minutes: Math.round(Number(hours.from) || 0), to_minutes: hours.to });
  return entry;
}

const FIELD_LABELS = { task_id: "task", user_id: "staff member", date: "date", start_time: "start", end_time: "end", duration_minutes: "hours", is_billable: "billable", description: "note" };

/** "Hours 1h → 2h, task Logo → Website: reason", with names from the lookups. */
export function describeHistory(entry, { taskName = (id) => id, userName = (id) => id } = {}) {
  if (!entry) return "";
  const value = (field, v) => {
    if (v == null || v === "") return "none";
    if (field === "duration_minutes") return formatDuration(v);
    if (field === "task_id") return taskName(v);
    if (field === "user_id") return userName(v);
    if (field === "is_billable") return v ? "yes" : "no";
    if (field.endsWith("_time")) return new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    return String(v);
  };
  const changes = Array.isArray(entry.changes) ? entry.changes
    : entry.from_minutes != null ? [{ field: "duration_minutes", from: entry.from_minutes, to: entry.to_minutes }] : [];
  const text = changes.filter((change) => change.field !== "end_time" || !changes.some((other) => other.field === "duration_minutes"))
    .map((change) => `${FIELD_LABELS[change.field] || change.field} ${value(change.field, change.from)} → ${value(change.field, change.to)}`).join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${entry.reason ? `: ${entry.reason}` : ""}`;
}
