/**
 * Which client a task belongs to: its own client_id first, then its project's client.
 * Time entries have no client of their own; they always take it from their task, so
 * fixing a task's client also corrects its past time entries.
 */
export function taskClientId(task, projectMap = {}) {
  if (!task) return "";
  return task.client_id || projectMap[task.project_id]?.client_id || "";
}

/** True when neither the task nor its project names a client. */
export function taskNeedsClient(task, projectMap = {}) {
  return Boolean(task) && !taskClientId(task, projectMap);
}

/**
 * Whether a task's client may be set to clientId without contradicting its project.
 * A task whose project belongs to a different client is left alone ("skipped").
 */
export function projectConflict(task, clientId, projectMap = {}) {
  const projectClient = projectMap[task?.project_id]?.client_id;
  return Boolean(projectClient && clientId && projectClient !== clientId);
}

const LAST_CLIENT_KEY = "agency-os:quick-add-client";

/** The last client chosen in My Day quick add on this device, per user. */
export function readLastClient(userId) {
  try {
    return window.localStorage.getItem(`${LAST_CLIENT_KEY}:${userId}`) || "";
  } catch {
    return "";
  }
}

export function rememberLastClient(userId, value) {
  try {
    if (value) window.localStorage.setItem(`${LAST_CLIENT_KEY}:${userId}`, value);
    else window.localStorage.removeItem(`${LAST_CLIENT_KEY}:${userId}`);
  } catch {
    // Private mode or full storage: just don't remember.
  }
}
