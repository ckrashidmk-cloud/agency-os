import { describe, it, expect } from "vitest";
import {
  contentDashboardCounts,
  filterByAssignment,
  groupMyContent,
  isPostLate,
  lateReason,
  movableStages,
  postChangeError,
  postStage,
  rolesOnPost,
  stagePatch,
  STAFF_STAGES,
} from "./postRules";

const TODAY = "2027-01-10";

describe("late rules", () => {
  it("is late when the creative deadline passed and work is still planned, writing or design", () => {
    for (const stage of ["planned", "writing", "design"]) {
      expect(lateReason({ workflow_stage: stage, creative_deadline: "2027-01-09" }, TODAY)).toBe("creative");
    }
  });

  it("is not late on the creative deadline day itself", () => {
    expect(isPostLate({ workflow_stage: "writing", creative_deadline: TODAY }, TODAY)).toBe(false);
  });

  it("ignores a passed creative deadline once creative work is done", () => {
    expect(isPostLate({ workflow_stage: "internal_review", creative_deadline: "2027-01-01" }, TODAY)).toBe(false);
  });

  it("is late when the approval deadline passed and it is not approved", () => {
    expect(lateReason({ workflow_stage: "client_approval", approval_deadline: "2027-01-09" }, TODAY)).toBe("approval");
    expect(lateReason({ workflow_stage: "revisions", approval_deadline: "2027-01-09" }, TODAY)).toBe("approval");
  });

  it("is never late when approved, scheduled or published", () => {
    for (const stage of ["approved", "scheduled", "published"]) {
      expect(isPostLate({ workflow_stage: stage, creative_deadline: "2026-01-01", approval_deadline: "2026-01-01" }, TODAY)).toBe(false);
    }
    expect(isPostLate({ status: "published", approval_deadline: "2026-01-01" }, TODAY)).toBe(false);
  });

  it("reads older posts that only have a status", () => {
    expect(postStage({ status: "draft" })).toBe("planned");
    expect(postStage({ status: "client_review" })).toBe("client_approval");
    expect(isPostLate({ status: "draft", creative_deadline: "2027-01-01" }, TODAY)).toBe(true);
  });
});

describe("who sees which posts", () => {
  const me = "u-me";
  const posts = [
    { id: "copy", assigned_copywriter: me },
    { id: "design", assigned_designer: me },
    { id: "am", account_manager: me },
    { id: "legacy", assigned_to: me },
    { id: "other", assigned_copywriter: "u-other", assigned_designer: "u-x", account_manager: "u-y" },
    { id: "none" },
  ];

  it("Assigned to me shows posts where I am copywriter, designer or account manager", () => {
    expect(filterByAssignment(posts, { mode: "mine", userId: me }).map((p) => p.id)).toEqual(["copy", "design", "am", "legacy"]);
  });

  it("All shows every post", () => {
    expect(filterByAssignment(posts, { mode: "all", userId: me })).toHaveLength(6);
  });

  it("does not treat assigned_to as mine when a different copywriter is set", () => {
    expect(rolesOnPost({ assigned_to: me, assigned_copywriter: "u-other" }, me)).toEqual([]);
  });

  it("groups My content by the deadline for my role", () => {
    const groups = groupMyContent([
      { id: "late-copy", assigned_copywriter: me, workflow_stage: "writing", creative_deadline: "2027-01-08", approval_deadline: "2027-01-20" },
      { id: "today-am", account_manager: me, workflow_stage: "client_approval", creative_deadline: "2027-01-01", approval_deadline: TODAY },
      { id: "up-design", assigned_designer: me, workflow_stage: "design", creative_deadline: "2027-01-15" },
      { id: "copy-done", assigned_copywriter: me, workflow_stage: "internal_review", creative_deadline: "2027-01-01" },
      { id: "approved", account_manager: me, workflow_stage: "approved", approval_deadline: "2027-01-01" },
      { id: "not-mine", assigned_copywriter: "u-other", workflow_stage: "writing", creative_deadline: "2027-01-01" },
    ], me, TODAY);
    expect(groups.late.map((g) => g.post.id)).toEqual(["late-copy"]);
    expect(groups.today.map((g) => g.post.id)).toEqual(["today-am"]);
    expect(groups.upcoming.map((g) => g.post.id)).toEqual(["up-design"]);
  });

  it("uses the earliest deadline when I hold two roles", () => {
    const groups = groupMyContent([
      { id: "both", assigned_copywriter: me, account_manager: me, workflow_stage: "writing", creative_deadline: "2027-01-12", approval_deadline: "2027-01-09" },
    ], me, TODAY);
    expect(groups.late[0]).toEqual({ post: expect.objectContaining({ id: "both" }), deadline: "2027-01-09" });
  });
});

describe("approval rules (mirror of the database trigger)", () => {
  it("lets staff create posts only in staff stages", () => {
    expect(postChangeError({ current: null, next: { workflow_stage: "planned", status: "draft" }, isAdmin: false })).toBe("");
    expect(postChangeError({ current: null, next: { workflow_stage: "approved", status: "draft" }, isAdmin: false })).toMatch(/administrator/);
  });

  it("lets staff move work through the five staff stages", () => {
    let current = { workflow_stage: "planned", status: "draft" };
    for (const stage of STAFF_STAGES.slice(1)) {
      const next = { ...current, ...stagePatch(current, stage) };
      expect(postChangeError({ current, next, isAdmin: false })).toBe("");
      current = next;
    }
  });

  it("stops staff approving, rejecting, publishing or scheduling", () => {
    const current = { workflow_stage: "client_approval", status: "client_review" };
    for (const stage of ["approved", "rejected", "published", "scheduled"]) {
      expect(postChangeError({ current, next: { ...current, ...stagePatch(current, stage) }, isAdmin: false })).not.toBe("");
    }
  });

  it("lets admins do all of it", () => {
    const current = { workflow_stage: "client_approval", status: "client_review" };
    for (const stage of ["approved", "rejected", "published", "scheduled"]) {
      expect(postChangeError({ current, next: { ...current, ...stagePatch(current, stage) }, isAdmin: true })).toBe("");
    }
  });

  it("lets staff edit content of an approved post without changing its stage", () => {
    const current = { workflow_stage: "approved", status: "client_review", caption: "old" };
    expect(postChangeError({ current, next: { ...current, caption: "new" }, isAdmin: false })).toBe("");
  });

  it("stops staff changing a published post at all", () => {
    const current = { workflow_stage: "published", status: "published", caption: "old" };
    expect(postChangeError({ current, next: { ...current, caption: "new" }, isAdmin: false })).toMatch(/published/);
    expect(postChangeError({ current, next: { ...current, caption: "new" }, isAdmin: true })).toBe("");
  });

  it("stops staff setting an admin-only status directly", () => {
    const current = { workflow_stage: "writing", status: "draft" };
    expect(postChangeError({ current, next: { ...current, status: "published" }, isAdmin: false })).not.toBe("");
  });

  it("offers staff only staff stages on the board, and nothing for published posts", () => {
    expect(movableStages({ workflow_stage: "writing" }, false)).toEqual(["planned", "design", "internal_review", "client_approval"]);
    expect(movableStages({ workflow_stage: "published" }, false)).toEqual([]);
    expect(movableStages({ workflow_stage: "writing" }, true)).toContain("approved");
  });
});

describe("dashboard counts", () => {
  it("counts late, due this week and waiting for approval", () => {
    const counts = contentDashboardCounts([
      { workflow_stage: "writing", creative_deadline: "2027-01-05", publish_date: "2027-01-12" },
      { workflow_stage: "client_approval", publish_date: "2027-01-14" },
      { workflow_stage: "internal_review", publish_date: "2027-02-01" },
      { workflow_stage: "published", publish_date: "2027-01-11" },
    ], TODAY, "2027-01-16");
    expect(counts.late).toHaveLength(1);
    expect(counts.dueThisWeek).toHaveLength(2);
    expect(counts.awaitingApproval).toHaveLength(2);
  });
});
