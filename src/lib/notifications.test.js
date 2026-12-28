import { describe, it, expect, vi } from "vitest";

const db = vi.hoisted(() => ({ upsert: vi.fn(async () => ({ error: null })), table: "" }));
vi.mock("@/lib/supabaseClient", () => ({
  requireSupabase: () => ({ from: (table) => { db.table = table; return { upsert: db.upsert }; } }),
}));

import { SETTINGS_UPSERT_COLUMNS, dueTasks, duePortalPosts, notificationService, timeAgo, todayInIndia, typesForRole } from "./notifications";

describe("Due today and Overdue, in Indian time", () => {
  // 20:00 UTC on 28 December is already 01:30 on 29 December in India.
  const lateEvening = new Date("2026-12-28T20:00:00Z");

  it("uses the Indian date, not the browser's", () => {
    expect(todayInIndia(lateEvening)).toBe("2026-12-29");
  });

  it("splits a person's own open tasks into overdue (oldest first) and due today", () => {
    const tasks = [
      { id: "a", assigned_to: "me", deadline: "2026-12-28", status: "todo" },
      { id: "b", assigned_to: "me", deadline: "2026-12-29", status: "in_progress" },
      { id: "c", assigned_to: "me", deadline: "2026-12-20T10:00:00Z", status: "review" },
      { id: "d", assigned_to: "me", deadline: "2026-12-01", status: "done" },
      { id: "e", assigned_to: "someone else", deadline: "2026-12-01", status: "todo" },
      { id: "f", assigned_to: "me", deadline: "", status: "todo" },
    ];
    const due = dueTasks(tasks, "me", lateEvening);
    expect(due.overdue.map((task) => task.id)).toEqual(["c", "a"]);
    expect(due.today.map((task) => task.id)).toEqual(["b"]);
  });

  it("customers: posts waiting for them, by approval deadline", () => {
    const due = duePortalPosts([
      { id: "w1", stage: "waiting", approval_deadline: "2026-12-29" },
      { id: "w2", stage: "waiting", approval_deadline: "2026-12-27" },
      { id: "x", stage: "approved", approval_deadline: "2026-12-27" },
      { id: "y", stage: "waiting", approval_deadline: "" },
    ], lateEvening);
    expect(due.today.map((post) => post.id)).toEqual(["w1"]);
    expect(due.overdue.map((post) => post.id)).toEqual(["w2"]);
  });
});

describe("types for each role", () => {
  it("staff get no admin or customer types; customers only theirs", () => {
    const staff = typesForRole("user").map((type) => type.kind);
    expect(staff).toContain("task_assigned");
    expect(staff).not.toContain("quote_accepted");
    expect(staff).not.toContain("quote_ready");
    expect(typesForRole("customer").map((type) => type.kind)).toEqual(["portal_post_waiting", "portal_post_updated", "quote_ready", "work_delivered"]);
    expect(typesForRole("admin").map((type) => type.kind)).toEqual(expect.arrayContaining(["client_request", "quote_declined", "lead_assigned"]));
  });
});

it("time ago", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  expect(timeAgo("2026-12-28T11:59:40Z", now)).toBe("Just now");
  expect(timeAgo("2026-12-28T11:55:00Z", now)).toBe("5 min ago");
  expect(timeAgo("2026-12-28T09:00:00Z", now)).toBe("3 h ago");
  expect(timeAgo("2026-12-26T12:00:00Z", now)).toBe("2 days ago");
});

describe("saving notification settings", () => {
  it("upserts one's own row by user_id, sending exactly the columns the migration lets people update", async () => {
    await notificationService.saveOffKinds("staff-1", ["task_priority_changed"]);
    expect(db.table).toBe("notification_settings");
    const [row, options] = db.upsert.mock.calls[0];
    expect(options).toEqual({ onConflict: "user_id" });
    expect(row).toMatchObject({ user_id: "staff-1", off_kinds: ["task_priority_changed"] });
    expect(Object.keys(row).sort()).toEqual([...SETTINGS_UPSERT_COLUMNS].sort());
  });
});
