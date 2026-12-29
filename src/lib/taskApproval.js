// Who may move a task where. The database (20270119000000_task_approval.sql) has
// the final say; these mirror it so the board can disable what would be refused.
import { requireSupabase } from "@/lib/supabaseClient";

export const TASK_APPROVAL_MIGRATION = "20270119000000_task_approval.sql";

export const APPROVAL_NEEDED = "Requires Reviewer/Admin approval";

const stage = (task) => task?.status || "todo";

/**
 * May this person approve the task (move it Review → Done), send it back, or reopen it?
 * Admins: always. Staff: as its Reviewer or the assignee's reporting manager, never
 * when the task is assigned to them.
 */
export function canApproveTask(task, user, userMap = {}) {
  if (!task || !user?.id) return false;
  if (user.role === "admin") return true;
  if (user.role === "customer") return false;
  if (task.assigned_to && task.assigned_to === user.id) return false;
  if (task.reviewer_id && task.reviewer_id === user.id) return true;
  return Boolean(task.assigned_to) && userMap[task.assigned_to]?.reporting_manager_id === user.id;
}

/**
 * The task's Reviewer who is neither its assignee nor the assignee's manager: they
 * may only approve, send back or reopen it, never change anything else on it.
 */
export function isReviewerOnly(task, user, userMap = {}) {
  if (!task || !user?.id || user.role === "admin") return false;
  if (task.reviewer_id !== user.id || task.assigned_to === user.id) return false;
  return !(task.assigned_to && userMap[task.assigned_to]?.reporting_manager_id === user.id);
}

/** Why this move is not allowed, or "" when it is. */
export function stageMoveBlock(task, to, user, userMap = {}) {
  if (!task || !user?.id) return "Sign in to move tasks.";
  const from = stage(task);
  if (from === to || user.role === "admin") return "";
  if (isReviewerOnly(task, user, userMap) && !["review", "done"].includes(from)) {
    return "As the reviewer you can move this task only once it is in Review.";
  }
  const approver = canApproveTask(task, user, userMap);
  if (from === "done" && !approver) return "Only the reviewer, the assignee's manager or an admin can reopen a finished task.";
  if (to === "done") {
    if (!approver) return `${APPROVAL_NEEDED}. You cannot approve your own task.`;
    if (from !== "review") return "A task goes to Done only from Review.";
  }
  if (from === "review" && to !== "done" && task.assigned_to !== user.id && !approver) {
    return "Only the assignee, the reviewer, the assignee's manager or an admin can move a task out of Review.";
  }
  return "";
}

/** A move that sends the task back from Review needs a reason: true when it does. */
export function moveNeedsReason(task, to, user) {
  return stage(task) === "review" && to !== "done" && stage(task) !== to && task?.assigned_to !== user?.id;
}

/** The stages a new task may start in for this person (staff cannot start one as Done). */
export function startStages(stages, user) {
  return user?.role === "admin" ? stages : stages.filter((value) => value !== "done");
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export const DEFAULT_TASK_CATEGORIES = ["Designs", "Posters", "Menu", "Web/Dev", "Print/Packaging", "Video", "Ads"];
export const NO_CATEGORY = "__none__";
export const ALL_CATEGORIES = "all";

/** The category a task is filed under: trimmed, "" when it has none. */
export function taskCategory(task) {
  return String(task?.category || "").trim();
}

/** Same category whatever the capitals or spacing ("posters " and "Posters"). */
const categoryKey = (value) => String(value || "").trim().toLowerCase();

/** The categories to offer: the defaults first, then any others in use, A–Z. */
export function categoryOptions(tasks = []) {
  const seen = new Map(DEFAULT_TASK_CATEGORIES.map((name) => [categoryKey(name), name]));
  const extra = [];
  for (const task of tasks) {
    const name = taskCategory(task);
    if (name && !seen.has(categoryKey(name))) { seen.set(categoryKey(name), name); extra.push(name); }
  }
  return [...DEFAULT_TASK_CATEGORIES, ...extra.sort((a, b) => a.localeCompare(b))];
}

/** Does the task belong to the chosen category chip? */
export function inCategory(task, category) {
  if (!category || category === ALL_CATEGORIES) return true;
  if (category === NO_CATEGORY) return !taskCategory(task);
  return categoryKey(taskCategory(task)) === categoryKey(category);
}

/**
 * Chips for the category bar: categories in use (pending = not Done), with how many
 * of those are overdue. Defaults with nothing in them are left out to keep the bar
 * short. "No category" comes last when any pending task has none.
 */
export function categoryChips(tasks = [], today = "") {
  const options = categoryOptions(tasks);
  const counts = new Map();
  for (const task of tasks) {
    if (stage(task) === "done") continue;
    const key = taskCategory(task) ? categoryKey(taskCategory(task)) : NO_CATEGORY;
    const entry = counts.get(key) || { pending: 0, overdue: 0 };
    entry.pending += 1;
    const due = String(task.deadline || "").slice(0, 10);
    if (due && today && due < today) entry.overdue += 1;
    counts.set(key, entry);
  }
  const chips = options
    .filter((name) => counts.has(categoryKey(name)))
    .map((name) => ({ value: name, label: name, ...counts.get(categoryKey(name)) }));
  if (counts.has(NO_CATEGORY)) chips.push({ value: NO_CATEGORY, label: "No category", ...counts.get(NO_CATEGORY) });
  return chips;
}

// ---------------------------------------------------------------------------
// Stage history (task_stage_events)
// ---------------------------------------------------------------------------

export const STAGE_LABELS = { todo: "To Do", in_progress: "In Progress", review: "Review", done: "Done", blocked: "Blocked" };
const ROLE_LABELS = { admin: "Admin", reviewer: "Reviewer", manager: "Manager", assignee: "Assignee", staff: "Staff", system: "System" };

/** One line of history: "Moved Review → Done", who, as what. */
export function describeStageEvent(event, userMap = {}) {
  const who = event.actor_id ? (userMap[event.actor_id]?.full_name || userMap[event.actor_id]?.email || "A team member") : "Automatic";
  const to = STAGE_LABELS[event.to_status] || event.to_status;
  const from = event.from_status ? STAGE_LABELS[event.from_status] || event.from_status : "";
  let action = from ? `${from} → ${to}` : `Created in ${to}`;
  if (event.from_status === "review" && event.to_status === "done") action = "Approved: Review → Done";
  else if (event.from_status === "review" && event.actor_role !== "assignee" && event.to_status !== "review") action = `Sent back: Review → ${to}`;
  return {
    action,
    who,
    role: ROLE_LABELS[event.actor_role] || event.actor_role,
    note: event.note || "",
    at: event.created_at,
    flag: event.self_finished ? "No separate review" : event.admin_override ? "Admin override" : "",
  };
}

/** A task's stage history, oldest first. Empty when the migration has not run. */
export async function loadStageEvents(taskId) {
  const { data, error } = await requireSupabase()
    .from("task_stage_events")
    .select("id,task_id,actor_id,actor_role,from_status,to_status,note,admin_override,self_finished,created_at")
    .eq("task_id", taskId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data || [];
}
