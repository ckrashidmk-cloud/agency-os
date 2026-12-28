// When a task was finished. From now on every save that makes a task Done records
// completed_at, and reopening it clears it. Older tasks have only their history:
// the time of the last "Moved to done" line, if it was moved on the board. Nothing
// else is guessed: without either, the finished date is "Not recorded".

const readArray = (value) => {
  if (Array.isArray(value)) return value;
  try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};

/** The fields to add when a Task is saved: completed_at set on Done, cleared on reopening. */
export function finishedStamp(previous, next, now = new Date()) {
  const wasDone = previous?.status === "done";
  const isDone = next?.status === "done";
  // Only the moment it becomes Done: an old Done task edited today keeps "Not recorded".
  if (isDone && !wasDone) return { completed_at: now.toISOString() };
  if (!isDone && next?.completed_at) return { completed_at: null };
  return {};
}

/**
 * When the task was finished, and how we know: { at, source } with source
 * "saved" (completed_at), "history" (the last "Moved to done" line) or "" (not recorded).
 */
export function finishedAt(task) {
  if (task?.status !== "done") return { at: "", source: "" };
  if (task.completed_at) return { at: task.completed_at, source: "saved" };
  const moves = readArray(task.activity_json).filter((line) => /^Moved to /i.test(String(line?.message || "")) && line.created_at);
  const last = moves.at(-1);
  if (last && /^Moved to done$/i.test(String(last.message).trim())) return { at: last.created_at, source: "history" };
  return { at: "", source: "" };
}
