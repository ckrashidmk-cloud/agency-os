// Timers left running. After 8 hours the person is asked "Are you still working?";
// stopping a timer that ran that long asks for the real end time or hours first.
// Saved time is never changed without the person entering it.
import { formatDuration } from "@/lib/format";

export const FORGOTTEN_TIMER_MINUTES = 8 * 60;
const KEPT_KEY = "agency-os:timer-kept";

export const isRunning = (log) => Boolean(log?.start_time) && !log?.end_time;

export function runningMinutes(log, now = new Date()) {
  if (!isRunning(log)) return 0;
  return Math.max(0, Math.floor((now.getTime() - new Date(log.start_time).getTime()) / 60000));
}

export const isForgottenTimer = (log, now = new Date()) => runningMinutes(log, now) >= FORGOTTEN_TIMER_MINUTES;

/**
 * "Keep going" is remembered only for this visit (this browser tab): the next
 * time the person opens the app, they are asked again.
 */
export function keptThisVisit(logId) {
  try { return JSON.parse(window.sessionStorage.getItem(KEPT_KEY) || "[]").includes(logId); } catch { return false; }
}

export function keepGoing(logId) {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEPT_KEY) || "[]");
    window.sessionStorage.setItem(KEPT_KEY, JSON.stringify([...new Set([...kept, logId])]));
  } catch { /* private mode: asked again on the next check */ }
}

export const shouldAskStillWorking = (log, now = new Date()) => isForgottenTimer(log, now) && !keptThisVisit(log.id);

const pad = (n) => String(n).padStart(2, "0");
/** A Date as the value of an <input type="datetime-local">, in the browser's time. */
export const toLocalInput = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

/**
 * What to save when the person stops a long timer with the real end time
 * (`end`, a Date) or the real minutes worked. Returns { patch } or { error }.
 * The time the timer actually ran is kept in a note when it differs.
 */
export function stopWithRealTime(log, { end, minutes } = {}, now = new Date()) {
  const start = new Date(log.start_time);
  const ran = runningMinutes(log, now);
  let worked;
  let endTime;
  if (end) {
    if (Number.isNaN(end.getTime())) return { error: "Enter the real end time." };
    if (end <= start) return { error: "The end time must be after the start." };
    if (end > now) return { error: "The end time cannot be in the future." };
    worked = Math.round((end - start) / 60000);
    endTime = end;
  } else {
    worked = Math.round(Number(minutes));
    if (!(worked > 0)) return { error: "Enter the hours you really worked." };
    if (worked > ran) return { error: `That is more than the timer ran (${formatDuration(ran)}).` };
    endTime = new Date(start.getTime() + worked * 60000);
  }
  if (!(worked > 0)) return { error: "The time worked must be more than 0." };
  const patch = { end_time: endTime.toISOString(), duration_minutes: worked };
  if (Math.abs(ran - worked) >= 1) patch.timer_note = `The timer ran ${formatDuration(ran)}; ${formatDuration(worked)} entered as the real time.`;
  return { patch };
}

/** Pages showing a timer listen for this to reload when it was stopped elsewhere. */
export const TIMER_STOPPED_EVENT = "agency-os:timer-stopped";
export const announceTimerStopped = (id) => window.dispatchEvent(new CustomEvent(TIMER_STOPPED_EVENT, { detail: { id } }));

/**
 * An admin's change to a saved entry's hours: the old value and the reason are
 * kept in the entry's notes (duration_edits). Returns { patch, entry } or { error }.
 */
export function durationEdit(log, { minutes, reason, by }, now = new Date()) {
  if (isRunning(log)) return { error: "Stop the timer before changing its hours." };
  if (log.invoice_id || log.already_invoiced) return { error: "This time is invoiced, so its hours cannot be changed." };
  const to = Math.round(Number(minutes));
  if (!(to > 0)) return { error: "Enter more than 0 minutes." };
  if (!String(reason || "").trim()) return { error: "Give a short reason for the change." };
  const from = Number(log.duration_minutes) || 0;
  if (to === from) return { error: "The hours are the same as before." };
  const entry = { at: now.toISOString(), by: by || "", from_minutes: from, to_minutes: to, reason: String(reason).trim().slice(0, 300) };
  return { patch: { duration_minutes: to }, entry };
}

export const lastDurationEdit = (log) => (Array.isArray(log?.duration_edits) ? log.duration_edits.at(-1) : null);
export const describeDurationEdit = (edit) => (edit ? `Hours changed from ${formatDuration(edit.from_minutes)} to ${formatDuration(edit.to_minutes)}: ${edit.reason}` : "");
