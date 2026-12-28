import { describe, it, expect } from "vitest";
import {
  approvalLogError,
  approvedBy,
  duplicatePostValues,
  changesClientView,
  isClientApproved,
  needsClientResend,
  clientDecision,
  clientRequestedChanges,
  canDeleteMedia,
  canReopen,
  contentDashboardCounts,
  isMediaLocked,
  LOCKED_FIELDS,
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
import { postReadinessProblem, isWaitingButNotReady } from "./postRules";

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

describe("approved and scheduled posts are locked for staff", () => {
  const approved = {
    id: "p1", client_id: "c1", workflow_stage: "approved", status: "client_review",
    title: "Reel", caption: "old", hashtags: "#a", hashtag_groups: "#a", platform: "instagram_reel",
    also_publish_on: ["facebook"], content_format: "reel", cover_image_url: "https://x/a.jpg", internal_notes: "",
  };
  const changed = {
    title: "New", caption: "new", hashtags: "#b", hashtag_groups: "#b", platform: "facebook",
    also_publish_on: ["linkedin"], content_format: "carousel", cover_image_url: "https://x/b.jpg",
    publish_date: "2027-02-01", publish_time: "11:00", creative_brief: "New brief",
    design_instructions: "New design", client_feedback: "New feedback",
  };

  it("covers exactly the fields in the request", () => {
    expect([...LOCKED_FIELDS].sort()).toEqual(Object.keys(changed).sort());
  });

  for (const field of Object.keys(changed)) {
    it(`rejects a staff change to ${field} with the reopen message`, () => {
      expect(postChangeError({ current: approved, next: { ...approved, [field]: changed[field] }, isAdmin: false }))
        .toBe("This post is approved. Ask an admin to reopen it.");
    });
  }

  it("uses the scheduled wording on a scheduled post", () => {
    const scheduled = { ...approved, workflow_stage: "scheduled", status: "scheduled" };
    expect(postChangeError({ current: scheduled, next: { ...scheduled, caption: "new" }, isAdmin: false }))
      .toBe("This post is scheduled. Ask an admin to reopen it.");
  });

  it("still lets staff edit internal notes", () => {
    expect(postChangeError({ current: approved, next: { ...approved, internal_notes: "Check spelling" }, isAdmin: false })).toBe("");
  });

  it("treats missing, empty text and empty lists as no change", () => {
    const sparse = { ...approved, caption: "", also_publish_on: [] };
    expect(postChangeError({ current: sparse, next: { ...sparse, caption: undefined, also_publish_on: null }, isAdmin: false })).toBe("");
  });

  it("stops staff moving an approved or scheduled post to any stage", () => {
    for (const stage of ["writing", "design", "revisions", "planned", "client_approval"]) {
      expect(postChangeError({ current: approved, next: { ...approved, workflow_stage: stage }, isAdmin: false })).toMatch(/reopen/);
    }
    expect(movableStages(approved, false)).toEqual([]);
    expect(movableStages({ ...approved, workflow_stage: "scheduled" }, false)).toEqual([]);
  });

  it("lets an admin change or reopen it", () => {
    expect(postChangeError({ current: approved, next: { ...approved, caption: "new" }, isAdmin: true })).toBe("");
    expect(postChangeError({ current: approved, next: { ...approved, ...stagePatch(approved, "revisions") }, isAdmin: true })).toBe("");
    expect(canReopen(approved, true)).toBe(true);
    expect(canReopen({ ...approved, workflow_stage: "scheduled" }, true)).toBe(true);
  });

  it("offers Reopen only to admins, and only on approved or scheduled posts", () => {
    expect(canReopen(approved, false)).toBe(false);
    expect(canReopen({ ...approved, workflow_stage: "writing" }, true)).toBe(false);
    expect(canReopen({ ...approved, workflow_stage: "published", status: "published" }, true)).toBe(false);
  });
});

describe("revisions", () => {
  const inRevisions = { id: "p2", client_id: "c1", workflow_stage: "revisions", status: "needs_edit" };

  it("lets staff move a post from revisions back to writing or design", () => {
    for (const stage of ["writing", "design"]) {
      expect(postChangeError({ current: inRevisions, next: { ...inRevisions, ...stagePatch(inRevisions, stage) }, isAdmin: false })).toBe("");
    }
    expect(movableStages(inRevisions, false)).toEqual(["writing", "design"]);
  });

  it("stops staff moving a post from revisions anywhere else", () => {
    for (const stage of ["planned", "internal_review", "client_approval"]) {
      expect(postChangeError({ current: inRevisions, next: { ...inRevisions, ...stagePatch(inRevisions, stage) }, isAdmin: false }))
        .toMatch(/writing or design/);
    }
  });

  it("does not limit admins", () => {
    expect(postChangeError({ current: inRevisions, next: { ...inRevisions, ...stagePatch(inRevisions, "client_approval") }, isAdmin: true })).toBe("");
  });
});

describe("post client", () => {
  const post = { id: "p3", client_id: "c1", workflow_stage: "writing", status: "draft" };

  it("stops staff changing a post's client", () => {
    expect(postChangeError({ current: post, next: { ...post, client_id: "c2" }, isAdmin: false })).toMatch(/client/);
  });

  it("lets an admin change it", () => {
    expect(postChangeError({ current: post, next: { ...post, client_id: "c2" }, isAdmin: true })).toBe("");
  });
});

describe("media lock", () => {
  it("locks media on approved, scheduled and published posts only", () => {
    expect(isMediaLocked({ workflow_stage: "approved" })).toBe(true);
    expect(isMediaLocked({ workflow_stage: "scheduled" })).toBe(true);
    expect(isMediaLocked({ workflow_stage: "published" })).toBe(true);
    expect(isMediaLocked({ status: "published" })).toBe(true);
    expect(isMediaLocked({ workflow_stage: "client_approval" })).toBe(false);
    expect(isMediaLocked({ workflow_stage: "revisions" })).toBe(false);
  });
});

describe("moving a post to another date", () => {
  const move = (post, isAdmin) => postChangeError({ current: post, next: { ...post, publish_date: "2027-03-01" }, isAdmin });

  it("blocks staff dragging an approved or scheduled post, with the reopen message", () => {
    expect(move({ workflow_stage: "approved", publish_date: "2027-02-01" }, false)).toBe("This post is approved. Ask an admin to reopen it.");
    expect(move({ workflow_stage: "scheduled", publish_date: "2027-02-01" }, false)).toBe("This post is scheduled. Ask an admin to reopen it.");
  });

  it("lets staff move a post in production, and admins move anything", () => {
    expect(move({ workflow_stage: "writing", publish_date: "2027-02-01" }, false)).toBe("");
    expect(move({ workflow_stage: "approved", publish_date: "2027-02-01" }, true)).toBe("");
  });
});

describe("deleting media", () => {
  const mine = { id: "p1", workflow_stage: "design", assigned_designer: "me" };

  it("lets staff delete media from their own post in production", () => {
    expect(canDeleteMedia(mine, { isAdmin: false, userId: "me" })).toBe(true);
    expect(canDeleteMedia({ ...mine, assigned_designer: "", account_manager: "me" }, { isAdmin: false, userId: "me" })).toBe(true);
  });

  it("stops staff on someone else's post", () => {
    expect(canDeleteMedia(mine, { isAdmin: false, userId: "you" })).toBe(false);
  });

  it("stops staff on approved, scheduled and published posts", () => {
    for (const workflow_stage of ["approved", "scheduled", "published"]) {
      expect(canDeleteMedia({ ...mine, workflow_stage }, { isAdmin: false, userId: "me" })).toBe(false);
    }
  });

  it("does not apply before the post is saved, and always allows admins", () => {
    expect(canDeleteMedia(null, { isAdmin: false, userId: "me" })).toBe(false);
    expect(canDeleteMedia({ ...mine, workflow_stage: "published" }, { isAdmin: true })).toBe(true);
  });
});

describe("approval history entries", () => {
  it("lets staff add a pending entry", () => {
    expect(approvalLogError({ post_id: "p1", status: "pending", client_feedback: "" }, { isAdmin: false })).toBe("");
  });

  it("stops staff recording decisions or writing in someone's name", () => {
    for (const status of ["approved", "rejected", "needs_edit"]) {
      expect(approvalLogError({ status }, { isAdmin: false })).toMatch(/administrator/);
    }
    expect(approvalLogError({ status: "pending", approved_by: "admin" }, { isAdmin: false })).toMatch(/administrator/);
    expect(approvalLogError({ status: "needs_edit", action: "reopened" }, { isAdmin: false })).toMatch(/administrator/);
  });

  it("lets admins record decisions", () => {
    expect(approvalLogError({ status: "approved", approved_by: "admin" }, { isAdmin: true })).toBe("");
  });
});

describe("client decisions from the portal", () => {
  const sentBack = { id: "p1", workflow_stage: "revisions", client_decision: "changes_requested", client_decision_comment: "Blue logo", client_decided_by_name: "Priya", client_decided_at: "2027-01-12T10:00:00Z", assigned_designer: "me", creative_deadline: "2027-01-08" };

  it("flags posts the client sent back while they wait for rework", () => {
    expect(clientRequestedChanges(sentBack)).toBe(true);
    expect(clientRequestedChanges({ ...sentBack, workflow_stage: "writing" })).toBe(false);
    expect(clientRequestedChanges({ ...sentBack, client_decision: "approved", workflow_stage: "approved" })).toBe(false);
  });

  it("describes the decision for the post", () => {
    expect(clientDecision(sentBack)).toEqual({ decision: "changes_requested", comment: "Blue logo", at: "2027-01-12T10:00:00Z", by: "Priya" });
    expect(clientDecision({})).toBeNull();
  });

  it("puts a sent-back post in the designer's My Day", () => {
    const groups = groupMyContent([sentBack], "me", "2027-01-13");
    expect(groups.late.map((item) => item.post.id)).toEqual(["p1"]);
  });
});

describe("client-approved posts", () => {
  const approvedByClient = {
    id: "p1", workflow_stage: "approved", status: "client_review", client_decision: "approved",
    title: "Reel", caption: "Hello", hashtag_groups: "#a", platform: "instagram_post", also_publish_on: ["facebook"],
    content_format: "Reel", publish_date: "2027-01-20", publish_time: "10:00", cover_image_url: "", internal_notes: "",
  };

  it("knows which posts the client approved", () => {
    expect(isClientApproved(approvedByClient)).toBe(true);
    expect(isClientApproved({ ...approvedByClient, workflow_stage: "scheduled" })).toBe(true);
    expect(isClientApproved({ ...approvedByClient, client_decision: "" })).toBe(false);
    expect(isClientApproved({ ...approvedByClient, workflow_stage: "published", status: "published" })).toBe(false);
  });

  it("treats every client-visible field as a change, and internal fields as not", () => {
    for (const [field, value] of Object.entries({
      title: "New", caption: "New", hashtag_groups: "#b", platform: "linkedin", also_publish_on: ["linkedin"],
      content_format: "Story", publish_date: "2027-02-01", publish_time: "18:00", cover_image_url: "https://x/c.jpg",
    })) {
      expect(changesClientView(approvedByClient, { [field]: value })).toBe(true);
    }
    expect(changesClientView(approvedByClient, { internal_notes: "x", creative_brief: "y", assigned_designer: "u2" })).toBe(false);
    expect(changesClientView(approvedByClient, { also_publish_on: ["facebook", "instagram_post"] })).toBe(false);
  });

  it("asks to send back only when something the client sees changes", () => {
    expect(needsClientResend(approvedByClient, { caption: "New" })).toBe(true);
    expect(needsClientResend(approvedByClient, {}, { mediaChanged: true })).toBe(true);
    expect(needsClientResend(approvedByClient, { internal_notes: "x" })).toBe(false);
    expect(needsClientResend(approvedByClient, { caption: "New", workflow_stage: "client_approval" })).toBe(false);
    expect(needsClientResend({ ...approvedByClient, client_decision: "" }, { caption: "New" })).toBe(false);
  });
});

describe("who approved a post", () => {
  it("credits the client only for their own approval", () => {
    expect(approvedBy({ workflow_stage: "approved", client_decision: "approved" })).toBe("client");
    expect(approvedBy({ workflow_stage: "scheduled", client_decision: "approved" })).toBe("client");
    expect(approvedBy({ workflow_stage: "published", status: "published", client_decision: "approved" })).toBe("client");
    expect(approvedBy({ workflow_stage: "approved" })).toBe("agency");
    expect(approvedBy({ workflow_stage: "approved", client_decision: "changes_requested" })).toBe("agency");
    expect(approvedBy({ workflow_stage: "revisions", client_decision: "approved" })).toBeNull();
    expect(approvedBy({ workflow_stage: "client_approval" })).toBeNull();
  });
});

describe("duplicatePostValues", () => {
  it("starts a planned draft without identity, history or the client's decision", () => {
    const copy = duplicatePostValues({
      id: "p1", title: "Reel", caption: "Hi", client_id: "c1", workflow_stage: "approved", status: "scheduled",
      created_by: "u1", batch_id: "b1", client_feedback: "ok", client_decision: "approved", client_decision_comment: "Nice",
      client_decided_at: "2027-01-01", client_decided_by: "x", client_decided_by_name: "Priya", client_previous_comment: "Earlier",
    });
    expect(copy).toEqual({ title: "Copy of Reel", caption: "Hi", client_id: "c1", workflow_stage: "planned", status: "draft", client_feedback: "" });
  });
});

describe("a post must be ready before the client sees it", () => {
  it("needs a caption and an image or video, unless an admin chose No image needed", () => {
    expect(postReadinessProblem({ caption: " ", mediaCount: 0 })).toMatch(/caption and at least one image or video/);
    expect(postReadinessProblem({ caption: "", mediaCount: 2 })).toBe("Add a caption before sending this to the client.");
    expect(postReadinessProblem({ caption: "Hi", mediaCount: 0 })).toBe("Add at least one image or video before sending this to the client.");
    expect(postReadinessProblem({ caption: "Hi", mediaCount: 1 })).toBe("");
    expect(postReadinessProblem({ caption: "Hi", coverImage: "https://cdn/c.jpg" })).toBe("");
    expect(postReadinessProblem({ caption: "Text only", noMediaNeeded: true })).toBe("");
  });

  it("lists posts already waiting for the client that are not ready", () => {
    const waiting = { workflow_stage: "client_approval", caption: "" };
    expect(isWaitingButNotReady(waiting, 1)).toBe(true);
    expect(isWaitingButNotReady({ ...waiting, caption: "Ready" }, 1)).toBe(false);
    expect(isWaitingButNotReady({ ...waiting, workflow_stage: "draft" }, 0)).toBe(false);
  });
});
