// Rules for social posts shared by the calendar, board, My Day and Dashboard.
// The approval rules mirror the database triggers in
// supabase/migrations/20261225000000_content_post_rules.sql and
// supabase/migrations/20261226000000_lock_approved_posts.sql and
// supabase/migrations/20261227000000_approval_log_task_media_rules.sql; keep them in step.

export const POST_STAGES = [
  "planned", "writing", "design", "internal_review", "client_approval",
  "approved", "scheduled", "published", "revisions", "rejected", "failed",
];

/** Stages staff (non-admins) may move a post to. Everything else is admin-only. */
export const STAFF_STAGES = ["planned", "writing", "design", "internal_review", "client_approval"];
const STAFF_STATUSES = ["draft", "internal_review", "client_review"];

/** Stages where a copywriter or designer still owes work. */
export const CREATIVE_STAGES = ["planned", "writing", "design"];
/** Stages after which nothing is late any more. */
export const DONE_STAGES = ["approved", "scheduled", "published"];

/** Stages where a post is locked for staff until an admin reopens it. */
export const LOCKED_STAGES = ["approved", "scheduled"];
/** Fields staff cannot change on an approved or scheduled post. Internal notes stay editable. */
export const LOCKED_FIELDS = [
  "title", "caption", "hashtags", "hashtag_groups", "platform",
  "also_publish_on", "content_format", "cover_image_url",
  "publish_date", "publish_time", "creative_brief", "design_instructions", "client_feedback",
];
/** From revisions, staff may only go back to these stages. */
export const REVISION_EXITS = ["writing", "design"];

/** The status saved alongside each stage (matches the post dialog's actions). */
export const STATUS_FOR_STAGE = {
  planned: "draft",
  writing: "draft",
  design: "draft",
  internal_review: "internal_review",
  client_approval: "client_review",
  scheduled: "scheduled",
  published: "published",
  revisions: "needs_edit",
  rejected: "needs_edit",
};

export function stageLabel(stage) {
  return String(stage || "planned").replaceAll("_", " ");
}

/** A post's stage. Older posts may only have `status`; same mapping as the database. */
export function postStage(post) {
  if (post?.workflow_stage) return post.workflow_stage;
  const status = post?.status;
  if (!status) return "planned";
  return { draft: "planned", client_review: "client_approval", needs_edit: "revisions" }[status] || status;
}

export function isPublished(post) {
  return postStage(post) === "published" || post?.status === "published";
}

/** Approved or scheduled: staff see it read-only until an admin reopens it. */
export function isContentLocked(post) {
  return Boolean(post) && LOCKED_STAGES.includes(postStage(post));
}

/** Approved, scheduled or published: only admins may change its media. */
export function isMediaLocked(post) {
  return isContentLocked(post) || isPublished(post);
}

/**
 * Can this user delete media from this post? Admins always; staff only from a post
 * they are assigned to that is not approved, scheduled or published.
 */
export function canDeleteMedia(post, { isAdmin, userId }) {
  if (isAdmin) return true;
  if (!post?.id || isMediaLocked(post)) return false;
  return [post.assigned_copywriter, post.assigned_designer, post.account_manager, post.assigned_to]
    .some((id) => id && id === userId);
}

/** Approval-history entries staff may add: pending only, with no decision fields. */
export function approvalLogError(entry, { isAdmin }) {
  if (isAdmin) return "";
  if ((entry?.status || "pending") !== "pending" || entry?.approved_by || entry?.action) {
    return "Only an administrator can record an approval decision.";
  }
  return "";
}

/** The message staff see on an approved or scheduled post. */
export function lockedMessage(post) {
  return `This post is ${postStage(post)}. Ask an admin to reopen it.`;
}

// Missing, null, "" and [] count as the same empty value (as in the database).
const fieldValue = (value) => (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0) ? null : JSON.stringify(value));

/**
 * Can this user save `next` over `current` (null when creating)?
 * Returns "" when allowed, otherwise the reason. Same rules as the database triggers.
 * Client access (which clients a staff member may post for) is checked by the
 * database only, because the app does not hold the full assignment list.
 */
export function postChangeError({ current, next, isAdmin }) {
  if (isAdmin) return "";
  if (current && isPublished(current)) return "Only an administrator can change a published post.";
  const newStage = postStage(next);
  const oldStage = current ? postStage(current) : null;
  if (current && isContentLocked(current)) {
    if (newStage !== oldStage) return lockedMessage(current);
    if (LOCKED_FIELDS.some((field) => fieldValue(next?.[field]) !== fieldValue(current[field]))) return lockedMessage(current);
  }
  if (oldStage === "revisions" && newStage !== oldStage && !REVISION_EXITS.includes(newStage)) {
    return "A post in revisions can only go back to writing or design.";
  }
  if (current && (next?.client_id || "") !== (current.client_id || "")) {
    return "Only an administrator can change a post's client.";
  }
  if (newStage !== oldStage && !STAFF_STAGES.includes(newStage)) {
    return `Only an administrator can move a post to “${stageLabel(newStage)}”.`;
  }
  const newStatus = next?.status || "draft";
  const oldStatus = current ? current.status || "draft" : null;
  if (newStatus !== oldStatus && !STAFF_STATUSES.includes(newStatus)) {
    return `Only an administrator can set a post's status to “${stageLabel(newStatus)}”.`;
  }
  return "";
}

/** Stages the board's "Move to" menu offers this user for this post. */
export function movableStages(post, isAdmin) {
  if (isAdmin) return POST_STAGES.filter((stage) => stage !== postStage(post));
  if (isPublished(post) || isContentLocked(post)) return [];
  if (postStage(post) === "revisions") return [...REVISION_EXITS];
  return STAFF_STAGES.filter((stage) => stage !== postStage(post));
}

/** Fields the client sees in the portal (media is checked separately). */
export const CLIENT_VISIBLE_FIELDS = [
  "title", "caption", "hashtags", "hashtag_groups", "platform", "also_publish_on",
  "content_format", "publish_date", "publish_time", "cover_image_url",
];

/** Approved by the client in the portal, and not yet published. Same rule as the database. */
export function isClientApproved(post) {
  return post?.client_decision === "approved"
    && ["approved", "scheduled"].includes(postStage(post))
    && post?.status !== "published";
}

// What the client sees, normalised the way the database compares it.
function clientView(post) {
  const platforms = [post?.platform, ...(Array.isArray(post?.also_publish_on) ? post.also_publish_on : [])]
    .filter(Boolean);
  return JSON.stringify({
    title: post?.title || "",
    caption: post?.caption || "",
    hashtags: post?.hashtag_groups || post?.hashtags || "",
    platforms: [...new Set(platforms)].sort(),
    content_format: post?.content_format || "",
    publish_date: post?.publish_date || "",
    publish_time: post?.publish_time || "",
    cover_image: post?.cover_image_url || "",
  });
}

/** Would saving `next` over `current` change what the client sees (ignoring media)? */
export function changesClientView(current, next) {
  return clientView(current) !== clientView({ ...current, ...next });
}

/** Must this change be sent back to the client first? `mediaChanged` covers uploads and removals. */
export function needsClientResend(current, next, { mediaChanged = false } = {}) {
  if (!isClientApproved(current)) return false;
  if (postStage({ ...current, ...next }) === "client_approval") return false;
  return mediaChanged || changesClientView(current, next);
}

/** The client asked for changes in the portal and the post is waiting for rework. */
export function clientRequestedChanges(post) {
  return postStage(post) === "revisions" && post?.client_decision === "changes_requested";
}

/** The client's latest portal decision, for display: null when there is none. */
export function clientDecision(post) {
  if (!post?.client_decision) return null;
  return {
    decision: post.client_decision,
    comment: post.client_decision_comment || "",
    at: post.client_decided_at || "",
    by: post.client_decided_by_name || "",
  };
}

/**
 * Who approved this post: "client" (in the portal), "agency" (an admin), or null
 * when it is not approved, scheduled or published.
 */
export function approvedBy(post) {
  const done = ["approved", "scheduled", "published"].includes(postStage(post)) || post?.status === "published";
  if (!done) return null;
  return post?.client_decision === "approved" ? "client" : "agency";
}

// Fields a copy must not carry over: identity, history and the client's decision.
const NOT_COPIED = [
  "id", "created_date", "updated_date", "batch_id", "batch_created_at", "published_at", "created_by",
  "media_assets", "assigned_to_name", "late",
  "client_decision", "client_decision_comment", "client_decided_at", "client_decided_by",
  "client_decided_by_name", "client_previous_comment",
];

/** Starting values for "Duplicate post": a fresh planned draft. */
export function duplicatePostValues(post) {
  const copy = Object.fromEntries(Object.entries(post || {}).filter(([key]) => !NOT_COPIED.includes(key)));
  return {
    ...copy,
    title: `Copy of ${post?.title || "post"}`,
    client_feedback: "",
    workflow_stage: "planned",
    status: "draft",
  };
}

/** Can an admin reopen this post for changes? */
export function canReopen(post, isAdmin) {
  return Boolean(isAdmin && post?.id && isContentLocked(post));
}

/** The record changes for moving a post to `stage`. */
export function stagePatch(post, stage) {
  const patch = { workflow_stage: stage };
  if (STATUS_FOR_STAGE[stage]) patch.status = STATUS_FOR_STAGE[stage];
  if (stage === "published") patch.published_at = new Date().toISOString();
  return patch;
}

// ---------------------------------------------------------------------------
// Late rules
// ---------------------------------------------------------------------------

const day = (value) => (value ? String(value).slice(0, 10) : "");

/**
 * Why a post is late, or "" when it is not.
 * Late when the creative deadline has passed and it is still planned/writing/design,
 * or the approval deadline has passed and it is not approved yet.
 * Approved, scheduled and published posts are never late.
 */
export function lateReason(post, today) {
  const stage = postStage(post);
  if (DONE_STAGES.includes(stage) || isPublished(post)) return "";
  const creative = day(post?.creative_deadline);
  if (creative && creative < today && CREATIVE_STAGES.includes(stage)) return "creative";
  const approval = day(post?.approval_deadline);
  if (approval && approval < today) return "approval";
  return "";
}

export function isPostLate(post, today) {
  return lateReason(post, today) !== "";
}

// ---------------------------------------------------------------------------
// Assignment and My Day
// ---------------------------------------------------------------------------

/** This user's roles on a post: "copywriter", "designer", "account_manager". */
export function rolesOnPost(post, userId) {
  if (!userId || !post) return [];
  const roles = [];
  if (post.assigned_copywriter === userId || (!post.assigned_copywriter && post.assigned_to === userId)) roles.push("copywriter");
  if (post.assigned_designer === userId) roles.push("designer");
  if (post.account_manager === userId) roles.push("account_manager");
  return roles;
}

export function isAssignedTo(post, userId) {
  return rolesOnPost(post, userId).length > 0;
}

/** Filter for the "Assigned to me" / "All" choice. */
export function filterByAssignment(posts, { mode, userId }) {
  return mode === "mine" ? posts.filter((post) => isAssignedTo(post, userId)) : posts;
}

/**
 * The deadline that matters to this user for a post, or null when they have
 * nothing left to do on it. Copywriters and designers work to the creative
 * deadline while the post is planned/writing/design; account managers work to
 * the approval deadline until it is approved. Falls back to the publish date.
 */
export function myDeadline(post, userId) {
  const stage = postStage(post);
  if (DONE_STAGES.includes(stage) || isPublished(post) || stage === "rejected" || stage === "failed") return null;
  const dates = [];
  for (const role of rolesOnPost(post, userId)) {
    if (role === "account_manager") dates.push(day(post.approval_deadline) || day(post.publish_date));
    // Revisions count as creative work again (for example, the client asked for changes).
    else if (CREATIVE_STAGES.includes(stage) || stage === "revisions") dates.push(day(post.creative_deadline) || day(post.publish_date));
  }
  const valid = dates.filter(Boolean).sort();
  return valid[0] || null;
}

/** Group a user's posts into Late, Today and Upcoming for My Day. */
export function groupMyContent(posts, userId, today) {
  const groups = { late: [], today: [], upcoming: [] };
  for (const post of posts) {
    const deadline = myDeadline(post, userId);
    if (!deadline) continue;
    const item = { post, deadline };
    if (deadline < today) groups.late.push(item);
    else if (deadline === today) groups.today.push(item);
    else groups.upcoming.push(item);
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.deadline.localeCompare(b.deadline));
  return groups;
}

/** Admin dashboard counts. */
export function contentDashboardCounts(posts, today, weekEnd) {
  const live = posts.filter((post) => !isPublished(post));
  return {
    late: posts.filter((post) => isPostLate(post, today)),
    dueThisWeek: live.filter((post) => day(post.publish_date) >= today && day(post.publish_date) <= weekEnd),
    awaitingApproval: posts.filter((post) => ["internal_review", "client_approval"].includes(postStage(post))),
  };
}

/**
 * What a post still needs before it goes to the client, or "" when it is ready.
 * Same rule as social_post_ready in the database: a caption, and at least one
 * image or video (a media file or a cover image), unless an admin chose
 * "No image needed".
 */
export function postReadinessProblem({ caption, noMediaNeeded = false, mediaCount = 0, coverImage = "" }) {
  const hasCaption = String(caption || "").trim() !== "";
  const hasMedia = noMediaNeeded || mediaCount > 0 || String(coverImage || "").trim() !== "";
  if (!hasCaption && !hasMedia) return "Add a caption and at least one image or video before sending this to the client.";
  if (!hasCaption) return "Add a caption before sending this to the client.";
  if (!hasMedia) return "Add at least one image or video before sending this to the client.";
  return "";
}

/** A post waiting for the client that is not ready (sent before the rule existed). */
export function isWaitingButNotReady(post, mediaCount = 0) {
  return postStage(post) === "client_approval"
    && postReadinessProblem({ caption: post?.caption, noMediaNeeded: Boolean(post?.no_media_needed), mediaCount, coverImage: post?.cover_image_url }) !== "";
}
