// Client requests: the page's tabs, the words customers see, the month's plan,
// and the messages to copy for WhatsApp. No database access here, except the
// small service at the end.
import { requireSupabase } from "@/lib/supabaseClient";
import { db } from "@/lib/dataClient";
import { formatCurrency } from "@/lib/format";

export const CLIENT_REQUESTS_MIGRATION = "20270117000000_client_requests.sql";

/** "When this client sends work". Empty means Ask me first. */
export const INTAKE_MODES = [
  { value: "task", label: "Straight to task", hint: "We make the task as soon as the request arrives." },
  { value: "ask", label: "Ask me first", hint: "The request waits for you to decide." },
  { value: "quote", label: "Quote first", hint: "You send a quote, and start once the client accepts." },
];
export const intakeMode = (client) => (["task", "ask", "quote"].includes(client?.intake_mode) ? client.intake_mode : "ask");
export const intakeModeLabel = (client) => INTAKE_MODES.find((mode) => mode.value === intakeMode(client))?.label || "Ask me first";

/** Suggest Straight to task for a monthly retainer that still asks first. Never switched on by itself. */
export const suggestStraightToTask = (form) => form?.budget_type === "monthly" && intakeMode(form) !== "task";

export const TABS = [
  { value: "new", label: "New" },
  { value: "quoted", label: "Quoted" },
  { value: "in_progress", label: "In progress" },
  { value: "delivered", label: "Delivered" },
  { value: "closed", label: "Closed" },
];

/** Which tab a request is in. Drafts are the client's own and are not shown. */
export function requestTab(job) {
  const status = job?.status || "draft";
  if (status === "draft") return "";
  if (status === "submitted") return job.project_id ? "in_progress" : "new";
  // A declined quote stays in Quoted, with "Revise quote".
  if (status === "quoted") return job.quote_decision === "accepted" && job.project_id ? "in_progress" : "quoted";
  if (status === "quote_declined") return "quoted";
  if (status === "not_taken_up") return "closed";
  if (["delivered", "completed", "reviewed"].includes(status)) return "delivered";
  return "in_progress";
}

/** The words a customer sees: Received, Quote ready, In progress, Delivered, Not taken up. */
export function customerStatusLabel(job) {
  const status = job?.status || "draft";
  if (status === "draft") return "Draft";
  if (status === "submitted") return "Received";
  if (status === "quoted") return job.quote_decision === "accepted" ? "In progress" : "Quote ready";
  if (["quote_declined", "not_taken_up"].includes(status)) return "Not taken up";
  if (["delivered", "completed", "reviewed"].includes(status)) return "Delivered";
  return "In progress";
}

/** Once work has started the client cannot change the request (the database agrees). */
export const customerCanEdit = (job) => ["draft", "submitted"].includes(job?.status || "draft");

/** The month in India, "yyyy-MM", as the database counts it. */
export function monthInIndia(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).format(date).slice(0, 7);
}

/** Same rule as request_plan_used() in the migration. */
export function countsTowardPlan(intake) {
  return Boolean(intake?.task_id) && intake.extra !== true && intake.repeat !== true && intake.outcome !== "not_taken_up";
}

/** "7 of 12 used this month", or null when the client has no monthly limit. */
export function planUsage(client, intakes = [], month = monthInIndia()) {
  const limit = Number(client?.intake_monthly_jobs);
  if (!Number.isInteger(limit) || limit <= 0) return null;
  const used = intakes.filter((intake) => intake.client_id === client.id && intake.month === month && countsTowardPlan(intake)).length;
  return { used, limit, label: `${used} of ${limit} used this month`, full: used >= limit };
}

/** The date `days` from today in India, "yyyy-MM-dd". */
export function daysFromTodayInIndia(days, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The normal task form, filled in from a request: the same defaults the database
 * uses for Straight to task (client's staff member, project, days to finish).
 */
export function taskFromRequest(job, client, users = []) {
  const staff = users.find((member) => member.id === client?.intake_staff_id && (member.status || "active") === "active");
  const days = Number(client?.intake_days);
  const deadline = String(job?.deadline || "").slice(0, 10) || (Number.isInteger(days) && days > 0 ? daysFromTodayInIndia(days) : "");
  return {
    title: job?.title || "",
    description: job?.description || "",
    client_id: job?.client_id || "",
    project_id: job?.project_id || client?.intake_project_id || "",
    assigned_to: staff?.id || "",
    deadline,
    job_request_id: job?.id,
    request_files: job?.attachments || [],
  };
}

/** Marks shown on a request card (admins). */
export function intakeMarks(intake, task) {
  const marks = [];
  if (!intake) return marks;
  if (intake.outcome === "over_plan") marks.push("Over this month's plan");
  if (intake.repeat) marks.push("Looks like a repeat");
  if (intake.outcome === "task_failed") marks.push("Task could not be made by itself");
  if (intake.extra) marks.push("Extra, not in the plan");
  if (task && !task.assigned_to && task.status !== "done") marks.push("Needs a staff member");
  return marks;
}

export const PORTAL_LABELS = { none: "No portal", invited: "Invited", active: "Portal active" };
export const portalLabel = (status) => PORTAL_LABELS[status] || PORTAL_LABELS.none;

export const ANSWER_WAYS = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "phone", label: "Phone" },
  { value: "email", label: "Email" },
  { value: "in_person", label: "In person" },
];
export const answerWayLabel = (value) => ANSWER_WAYS.find((way) => way.value === value)?.label || "WhatsApp";

const clean = (text) => String(text || "").trim();

export function quoteWhatsappText(job) {
  return [
    `Quote: ${clean(job?.title) || "Your request"}`,
    `Amount: ${formatCurrency(Number(job?.quote_amount) || 0, job?.currency || "INR")}`,
    clean(job?.quote_notes),
    "Please reply YES to go ahead, or tell us what to change.",
  ].filter(Boolean).join("\n\n");
}

export function deliveryWhatsappText(job, note = "") {
  return [`Your work is ready: ${clean(job?.title) || "your request"}`, clean(note), "Please take a look and let us know if anything needs changing."].filter(Boolean).join("\n\n");
}

export function postApprovalWhatsappText(post) {
  return [clean(post?.caption), "Is this post OK to publish? Please reply YES to approve, or tell us what to change."].filter(Boolean).join("\n\n");
}

export const whatsappShareUrl = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;

export async function copyText(text) {
  await navigator.clipboard.writeText(text);
}

const rpc = async (name, args) => {
  const { data, error } = await requireSupabase().rpc(name, args);
  if (error) throw error;
  return data;
};

export const clientRequestService = {
  linkTask: (jobId) => rpc("link_request_task", { target_job_id: jobId }),
  addComment: (jobId, text) => rpc("add_request_comment", { target_job_id: jobId, comment_text: text }),
  recordQuoteAnswer: (jobId, accept, via, note = "") => rpc("record_quote_answer", { target_job_id: jobId, accept_quote: accept, answered_via: via, answer_note: note }),
  markDelivered: (jobId, via, note = "") => rpc("mark_request_delivered", { target_job_id: jobId, delivered_via: via, delivery_note: note }),
  async portalStatuses() {
    const rows = await rpc("client_portal_statuses", {});
    return Object.fromEntries((rows || []).map((row) => [row.client_id, row.portal_status]));
  },
};

/**
 * Save what was decided about a request on its private record (admins only).
 * Requests from before this feature have none yet: it is made then.
 */
export async function saveIntake(job, patch) {
  const existing = await db.entities.RequestIntake.get(job.id);
  if (existing) return db.entities.RequestIntake.update(job.id, patch, { base: existing });
  return db.entities.RequestIntake.create({
    id: job.id, job_id: job.id, client_id: job.client_id, mode: "ask", outcome: "needs_decision",
    month: monthInIndia(new Date(job.submitted_at || job.created_date || Date.now())),
    submitted_at: job.submitted_at || new Date().toISOString(),
    repeat: false, repeat_of: "", extra: false, task_id: "", needs_staff: false, not_now_reason: "",
    ...patch,
  });
}

/** Work started another way (a project or a content post): the request is In progress. */
export async function startRequestWork(job, { outcome, ...links }) {
  await db.entities.JobRequest.update(job.id, { status: "in_progress", ...(links.project_id ? { project_id: links.project_id } : {}) });
  await saveIntake(job, { outcome, ...links });
}

/** "Not now", with a reason only admins see. The client sees "Not taken up". */
export async function closeRequest(job, reason) {
  await db.entities.JobRequest.update(job.id, { status: "not_taken_up" });
  await saveIntake(job, { outcome: "not_taken_up", not_now_reason: String(reason || "").trim() });
}
