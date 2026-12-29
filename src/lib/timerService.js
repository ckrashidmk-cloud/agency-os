// One person, one running timer. Starting, stopping and switching go through the
// database (start_timer, stop_timer, switch_timer), so its clock decides the time and
// a Switch is one step: the stop and the start both happen, or neither does.
// See supabase/migrations/20270118000000_one_timer_per_person.sql.
import { requireSupabase } from "@/lib/supabaseClient";
import { db } from "@/lib/dataClient";
import { formatDate, nowISO, todayISO, workspaceTimezone } from "@/lib/format";
import { announceTimerStopped, isRunning } from "@/lib/forgottenTimer";

/** Pages and the timer bar listen for this, to read the running timer again. */
export const announceTimerChanged = (id = "") => announceTimerStopped(id);

// Before the migration has run, the functions are missing: fall back to a plain save.
const missingFunction = (error) => error?.code === "PGRST202" || error?.code === "42883" || /could not find the function/i.test(error?.message || "");

async function rpc(name, args) {
  const { data, error } = await requireSupabase().rpc(name, args);
  if (error) throw error;
  return data;
}

const details = ({ id, task_id, is_billable = true, description = "" }) => ({ ...(id ? { id } : {}), task_id, is_billable, description });

/** Start a timer for the person signed in. */
export async function startTimer(userId, entry) {
  try {
    return await rpc("start_timer", { details: details(entry) });
  } catch (error) {
    if (!missingFunction(error)) throw error;
    return db.entities.TimeLog.create({ ...details(entry), entry_method: "timer", user_id: userId, start_time: nowISO(), date: todayISO() });
  }
}

/**
 * Stop a timer. realEnd (an ISO time) is the real stop time of a timer left running;
 * otherwise the database's time. reason: an admin stopping someone else's timer.
 * Returns { stopped, overlaps: [{ id, text }] }: a stop is never refused for an
 * overlap, so the person is shown what to check instead.
 */
export async function stopTimer(log, { realEnd = null, note = "", reason = "" } = {}) {
  try {
    return await rpc("stop_timer", { log_id: log.id, real_end: realEnd, note: note || null, reason: reason || null });
  } catch (error) {
    if (!missingFunction(error)) throw error;
    const end = realEnd || nowISO();
    const patch = { end_time: end, duration_minutes: Math.max(1, Math.round((new Date(end) - new Date(log.start_time)) / 60000)) };
    if (note) patch.timer_note = note;
    if (reason) patch.stop_reason = reason;
    return { stopped: await db.entities.TimeLog.update(log.id, patch, { base: log }), overlaps: [] };
  }
}

/** Stop the running timer and start the next task, in one step. Returns { stopped, started, overlaps }. */
export async function switchTimer(log, entry, { realEnd = null, note = "" } = {}) {
  return rpc("switch_timer", { stop_log_id: log.id, details: details(entry), real_end: realEnd, note: note || null });
}

/** The person's running timer, read fresh (another device may have started or stopped one). */
export async function fetchRunningTimer(userId) {
  if (!userId) return null;
  const { items } = await db.entities.TimeLog.filter({ user_id: userId }, { sort: "-created_date", limit: 50 });
  return (items || []).filter(isRunning).sort((a, b) => String(b.start_time).localeCompare(String(a.start_time)))[0] || null;
}

/**
 * What a refused save means. { kind: "running", id } when a timer already runs (on
 * another device, or a double click); { kind: "overlap", id, message } when the time
 * overlaps another entry; { kind: "stopped" } when the timer was already stopped.
 */
export function timerError(error) {
  const detail = String(error?.details || error?.detail || "");
  const hint = String(error?.hint || "");
  if (hint === "timer_running" || detail.startsWith("running:") || (error?.code === "23505" && /one_running_timer|timer running/i.test(`${error?.message} ${detail}`))) {
    return { kind: "running", id: detail.startsWith("running:") ? detail.slice(8) : "", message: error?.message || "" };
  }
  if (hint === "time_overlap" || error?.code === "23P01") {
    return { kind: "overlap", id: detail.startsWith("overlap:") ? detail.slice(8) : "", message: error?.message || "This time overlaps another entry." };
  }
  if (hint === "timer_not_running") return { kind: "stopped", message: error?.message || "" };
  return null;
}

// --- Overlaps, checked before saving (the database checks again) -------------------------

const minute = (iso) => Math.floor(new Date(iso).getTime() / 60000);
const clock = (iso, timezone) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const dayIn = (iso, timezone) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(iso));

/**
 * The first entry of the same person that a time overlaps, compared to the minute (an
 * entry may start in the same minute another ends). A running timer is still going.
 * Entries with no start time cannot overlap anything.
 */
export function findOverlap(logs, { id, user_id: userId, start_time: start, end_time: end }) {
  if (!start || !userId) return null;
  const from = minute(start);
  const to = end ? minute(end) : Infinity;
  return (logs || [])
    .filter((log) => log.id !== id && log.user_id === userId && log.start_time)
    // An entry that fills no whole minute takes up no time (as in the database).
    .filter((log) => !log.end_time || minute(log.start_time) < minute(log.end_time))
    .filter((log) => minute(log.start_time) < to && from < (log.end_time ? minute(log.end_time) : Infinity))
    .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)))[0] || null;
}

/** "Abhijith already has 10:00 to 12:00 on Dubai visiting card." (the database says the same). */
export function overlapMessage(clash, { near, person = "", you = false, taskTitle = "" } = {}) {
  const timezone = workspaceTimezone();
  const who = you ? "You already have" : `${person || "This person"} already has`;
  const when = clash.end_time
    ? `${clock(clash.start_time, timezone)} to ${clock(clash.end_time, timezone)}`
    : `a timer running since ${clock(clash.start_time, timezone)}`;
  const day = near && dayIn(clash.start_time, timezone) !== dayIn(near, timezone) ? ` on ${formatDate(dayIn(clash.start_time, timezone))}` : "";
  return `${who} ${when}${day} on ${taskTitle || "a deleted task"}.`;
}
