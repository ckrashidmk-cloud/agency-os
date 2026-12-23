// Customer portal: content approval helpers.

export const PORTAL_GROUPS = [
  { key: "waiting", label: "Waiting for you", empty: "Nothing is waiting for your approval right now." },
  { key: "approved", label: "Approved", empty: "Posts you approve will appear here." },
  { key: "changes_requested", label: "Changes requested", empty: "Posts you send back for changes will appear here until we start on them." },
];

/** Group portal posts by stage. Waiting posts: soonest deadline first; others: latest first. */
export function groupPortalPosts(posts = []) {
  const groups = { waiting: [], approved: [], changes_requested: [] };
  for (const post of posts) if (groups[post?.stage]) groups[post.stage].push(post);
  const key = (post) => `${post.approval_deadline || post.publish_date || "9999"} ${post.publish_date || ""}`;
  groups.waiting.sort((a, b) => key(a).localeCompare(key(b)));
  const decided = (a, b) => String(b.client_decided_at || b.publish_date || "").localeCompare(String(a.client_decided_at || a.publish_date || ""));
  groups.approved.sort(decided);
  groups.changes_requested.sort(decided);
  return groups;
}

/** The post changed after the customer opened it (database error P0409). */
export function isChangedPostError(error) {
  return error?.code === "P0409" || /changed since you opened it/i.test(error?.message || "");
}

/** A plain message for a failed response. */
export function responseErrorMessage(error) {
  if (isChangedPostError(error)) return "This post has changed since you opened it. Please review the new version.";
  const message = error?.message || "";
  if (/not waiting for your approval/i.test(message)) return "This post is no longer waiting for your approval. The list has been refreshed.";
  if (/tell us what you would like changed/i.test(message)) return "Please tell us what you would like changed.";
  return "We could not save your response. Please check your connection and try again.";
}
