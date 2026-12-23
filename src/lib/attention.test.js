import { describe, it, expect } from "vitest";
import { needsAttention, isLongRunningTimer } from "./attention";

const NOW = new Date("2026-12-23T15:00:00Z");
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3600000).toISOString();

const tasks = [
  { id: "t1", assigned_to: "me", deadline: "2026-12-01", status: "todo", client_id: "c1" },
  { id: "t2", assigned_to: "other", deadline: "2026-12-01", status: "in_progress", client_id: "c1" },
  { id: "t3", assigned_to: "other", deadline: "2026-12-01", status: "done", client_id: "c1" },
  { id: "t4", assigned_to: "me", status: "todo" },
  { id: "t5", assigned_to: "other", status: "todo", project_id: "p-no-client" },
  { id: "t6", assigned_to: "other", status: "todo", project_id: "p1" },
];
const projectMap = { "p-no-client": { id: "p-no-client" }, p1: { id: "p1", client_id: "c1" } };
const posts = [
  { id: "s1", status: "internal_review", assigned_designer: "me" },
  { id: "s2", status: "client_approval", assigned_to: "other" },
  { id: "s3", status: "planned", assigned_designer: "me" },
];
const timeLogs = [
  { id: "l1", user_id: "me", start_time: hoursAgo(5) },
  { id: "l2", user_id: "other", start_time: hoursAgo(6) },
  { id: "l3", user_id: "other", start_time: hoursAgo(1) },
  { id: "l4", user_id: "me", start_time: hoursAgo(9), end_time: hoursAgo(1) },
];
const invitations = [{ id: "i1", status: "expired" }, { id: "i2", status: "sent" }];
const lists = { tasks, posts, timeLogs, invitations };

const byKey = (result) => Object.fromEntries(result.items.map((item) => [item.key, item]));

describe("needsAttention", () => {
  it("counts the whole workspace for admins, with links to the filtered pages", () => {
    const items = byKey(needsAttention({ isAdmin: true, userId: "me", lists, projectMap, now: NOW }));
    expect(items.overdue).toMatchObject({ count: 2, label: "2 overdue tasks", to: "/tasks?filter=overdue" });
    expect(items.needs_client).toMatchObject({ count: 2, label: "2 tasks need a client", to: "/tasks?filter=needs_client" });
    expect(items.approval).toMatchObject({ count: 2, to: "/content-calendar?stage=approval" });
    expect(items.long_timers).toMatchObject({ count: 2, label: "2 timers running over 4 hours", to: "/time?running=long" });
    expect(items.expired_invitations).toMatchObject({ count: 1, label: "1 staff invitation has expired", to: "/staff?invitations=expired" });
  });

  it("counts only the user's own work for staff, and never invitations", () => {
    const items = byKey(needsAttention({ isAdmin: false, userId: "me", lists, projectMap, now: NOW }));
    expect(items.overdue).toMatchObject({ count: 1, label: "1 overdue task", to: "/tasks?filter=overdue&assignee=me" });
    expect(items.needs_client).toMatchObject({ count: 1, to: "/tasks?filter=needs_client&assignee=me" });
    expect(items.approval).toMatchObject({ count: 1, label: "1 post waiting for approval" });
    expect(items.long_timers).toMatchObject({ count: 1 });
    expect(items.expired_invitations).toBeUndefined();
  });

  it("returns no items when there is nothing to do", () => {
    const result = needsAttention({ isAdmin: true, userId: "me", lists: { tasks: [], posts: [], timeLogs: [], invitations: [], proposals: [] }, now: NOW });
    expect(result).toEqual({ items: [], unchecked: [] });
  });

  it("reports lists that could not be loaded instead of counting them as 0", () => {
    const result = needsAttention({ isAdmin: true, userId: "me", lists: { tasks: [], timeLogs: [], invitations: [], proposals: [] }, now: NOW });
    expect(result.items).toEqual([]);
    expect(result.unchecked).toEqual(["posts waiting for approval"]);
  });

  it("treats exactly 4 hours as not yet long", () => {
    expect(isLongRunningTimer({ start_time: hoursAgo(4) }, NOW)).toBe(false);
    expect(isLongRunningTimer({ start_time: hoursAgo(4.1) }, NOW)).toBe(true);
    expect(isLongRunningTimer({ start_time: hoursAgo(9), end_time: hoursAgo(1) }, NOW)).toBe(false);
  });
});
