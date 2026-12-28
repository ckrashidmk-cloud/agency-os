// Notifications inside the app. The database creates them (see
// 20270116000000_notifications.sql); the app only reads them, marks them read or
// unread, and saves which types each person switched off.
import { requireSupabase } from "@/lib/supabaseClient";

/** Each type, who gets it, and its label in Settings. */
export const NOTIFICATION_TYPES = [
  { kind: "task_assigned", roles: ["user", "admin"], label: "A task is assigned to you" },
  { kind: "task_due_changed", roles: ["user", "admin"], label: "Your task's due date changes" },
  { kind: "task_priority_changed", roles: ["user", "admin"], label: "Your task's priority changes" },
  { kind: "review_requested", roles: ["user", "admin"], label: "Someone asks you to review a task" },
  { kind: "task_sent_back", roles: ["user", "admin"], label: "Your task is sent back from review" },
  { kind: "post_assigned", roles: ["user", "admin"], label: "A post is assigned to you" },
  { kind: "payslip_ready", roles: ["user", "admin"], label: "Your payslip is ready" },
  { kind: "lead_assigned", roles: ["user", "admin"], label: "A lead is assigned to you" },
  { kind: "client_approved_post", roles: ["admin"], label: "A client approves a post" },
  { kind: "client_requested_changes", roles: ["admin"], label: "A client asks for changes to a post" },
  { kind: "client_request", roles: ["admin"], label: "A new client request arrives" },
  // From 20270117000000_client_requests.sql.
  { kind: "new_task_from_client", roles: ["admin"], label: "A client's request becomes a task by itself" },
  { kind: "over_plan", roles: ["admin"], label: "A client is over this month's plan" },
  { kind: "ready_to_deliver", roles: ["admin"], label: "A task from a client's request is done" },
  { kind: "request_comment", roles: ["user", "admin"], label: "A client comments on a request" },
  { kind: "task_ready_for_review", roles: ["admin"], label: "A task is ready for review" },
  { kind: "quote_accepted", roles: ["admin"], label: "A client accepts a quote" },
  { kind: "quote_declined", roles: ["admin"], label: "A client declines a quote" },
  { kind: "portal_post_waiting", roles: ["customer"], label: "A post is waiting for your approval" },
  { kind: "portal_post_updated", roles: ["customer"], label: "A post was updated after your comment" },
  { kind: "quote_ready", roles: ["customer"], label: "Your quote is ready" },
  { kind: "work_delivered", roles: ["customer"], label: "Work is delivered" },
];

export const typesForRole = (role) => NOTIFICATION_TYPES.filter((type) => type.roles.includes(role === "admin" ? "admin" : role === "customer" ? "customer" : "user"));

/** The columns saveOffKinds sends. Upsert updates each of them, so each needs update permission (see the migration). */
export const SETTINGS_UPSERT_COLUMNS = ["user_id", "off_kinds", "updated_at"];

const client = () => requireSupabase();
const fail = (error, what) => {
  if (error) throw new Error(error.message || `Could not ${what}.`);
};

export const notificationService = {
  /** The latest 30 (or unread only), each with `available`. */
  async list({ unreadOnly = false } = {}) {
    const { data, error } = await client().rpc("my_notifications", { unread_only: unreadOnly });
    fail(error, "load notifications");
    return data || [];
  },
  /** Unread count: counted by the database, no rows sent. */
  async unreadCount(userId) {
    const { count, error } = await client().from("notifications").select("id", { count: "exact", head: true }).eq("recipient_id", userId).is("read_at", null);
    fail(error, "count notifications");
    return count || 0;
  },
  /** Marks it read; returns the link, or null when the record is no longer open to this person. */
  async open(id) {
    const { data, error } = await client().rpc("open_notification", { target_notification: id });
    fail(error, "open the notification");
    return data || null;
  },
  async setRead(id, read) {
    const { error } = await client().from("notifications").update({ read_at: read ? new Date().toISOString() : null }).eq("id", id);
    fail(error, read ? "mark it read" : "mark it unread");
  },
  async markAllRead(userId) {
    const { error } = await client().from("notifications").update({ read_at: new Date().toISOString() }).eq("recipient_id", userId).is("read_at", null);
    fail(error, "mark all as read");
  },
  async loadOffKinds(userId) {
    const { data, error } = await client().from("notification_settings").select("off_kinds").eq("user_id", userId).maybeSingle();
    fail(error, "load notification settings");
    return data?.off_kinds || [];
  },
  async saveOffKinds(userId, offKinds) {
    const row = { user_id: userId, off_kinds: offKinds, updated_at: new Date().toISOString() };
    const { error } = await client().from("notification_settings").upsert(row, { onConflict: "user_id" });
    fail(error, "save notification settings");
  },
};

// --- Due today and overdue: worked out from live data, never stored -------------

/** Today in Indian time, as yyyy-mm-dd. */
export function todayInIndia(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const DONE_TASK = new Set(["done", "delivered"]);

/** A person's own open tasks due today and overdue (by Indian date). */
export function dueTasks(tasks = [], userId, now = new Date()) {
  const today = todayInIndia(now);
  const mine = tasks.filter((task) => task.assigned_to === userId && task.deadline && !DONE_TASK.has(task.status));
  const day = (task) => String(task.deadline).slice(0, 10);
  const byDay = (a, b) => day(a).localeCompare(day(b));
  return {
    overdue: mine.filter((task) => day(task) < today).sort(byDay),
    today: mine.filter((task) => day(task) === today),
  };
}

/** A customer's posts waiting for approval, due today or late (approval deadline, Indian date). */
export function duePortalPosts(posts = [], now = new Date()) {
  const today = todayInIndia(now);
  // A portal post's stage is "waiting" while it waits for the client.
  const waiting = posts.filter((post) => post.stage === "waiting" && post.approval_deadline);
  const day = (post) => String(post.approval_deadline).slice(0, 10);
  return {
    overdue: waiting.filter((post) => day(post) < today),
    today: waiting.filter((post) => day(post) === today),
  };
}

/** "Just now", "5 min ago", "3 h ago", "2 days ago", or the date. */
export function timeAgo(value, now = new Date()) {
  const minutes = Math.floor((now - new Date(value)) / 60000);
  if (!(minutes >= 1)) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}
