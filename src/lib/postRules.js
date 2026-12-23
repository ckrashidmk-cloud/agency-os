// Rules for social posts shared by the calendar, board, My Day and Dashboard.
// The approval rules mirror the database trigger in
// supabase/migrations/20261225000000_content_post_rules.sql; keep them in step.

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

/**
 * Can this user save `next` over `current` (null when creating)?
 * Returns "" when allowed, otherwise the reason. Same rules as the database trigger.
 */
export function postChangeError({ current, next, isAdmin }) {
  if (isAdmin) return "";
  if (current && isPublished(current)) return "Only an administrator can change a published post.";
  const newStage = postStage(next);
  const oldStage = current ? postStage(current) : null;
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
  if (isPublished(post)) return [];
  return STAFF_STAGES.filter((stage) => stage !== postStage(post));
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
    else if (CREATIVE_STAGES.includes(stage)) dates.push(day(post.creative_deadline) || day(post.publish_date));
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
