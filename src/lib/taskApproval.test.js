import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canApproveTask, isReviewerOnly, stageMoveBlock, moveNeedsReason, startStages, categoryOptions, categoryChips,
  inCategory, describeStageEvent, NO_CATEGORY, ALL_CATEGORIES, TASK_APPROVAL_MIGRATION, APPROVAL_NEEDED,
} from "./taskApproval";
import { REQUIRED_SCHEMA } from "./schemaCheck";

const admin = { id: "a", role: "admin" };
const staff = { id: "s", role: "user" };
const manager = { id: "m", role: "user" };
const reviewer = { id: "r", role: "user" };
const other = { id: "o", role: "user" };
const userMap = { s: { id: "s", reporting_manager_id: "m" }, m: { id: "m" } };
const task = (status, extra = {}) => ({ id: "t", status, assigned_to: "s", reviewer_id: "r", ...extra });

describe("canApproveTask", () => {
  it("lets the reviewer, the assignee's manager and admins approve", () => {
    expect(canApproveTask(task("review"), reviewer, userMap)).toBe(true);
    expect(canApproveTask(task("review"), manager, userMap)).toBe(true);
    expect(canApproveTask(task("review"), admin, userMap)).toBe(true);
    expect(canApproveTask(task("review"), other, userMap)).toBe(false);
  });

  it("never lets staff approve their own task, even as its reviewer or as a manager", () => {
    expect(canApproveTask(task("review"), staff, userMap)).toBe(false);
    expect(canApproveTask(task("review", { assigned_to: "m", reviewer_id: "m" }), manager, userMap)).toBe(false);
  });

  it("leaves a task with no reviewer and no manager to admins", () => {
    const lone = task("review", { assigned_to: "o", reviewer_id: "" });
    expect(canApproveTask(lone, manager, userMap)).toBe(false);
    expect(canApproveTask(lone, admin, userMap)).toBe(true);
  });

  it("never lets customers approve", () => {
    expect(canApproveTask(task("review", { reviewer_id: "c" }), { id: "c", role: "customer" }, userMap)).toBe(false);
  });
});

describe("stageMoveBlock", () => {
  it("lets the assignee move up to Review but not to Done", () => {
    expect(stageMoveBlock(task("todo"), "in_progress", staff, userMap)).toBe("");
    expect(stageMoveBlock(task("in_progress"), "review", staff, userMap)).toBe("");
    expect(stageMoveBlock(task("review"), "done", staff, userMap)).toContain(APPROVAL_NEEDED);
    expect(stageMoveBlock(task("in_progress"), "done", staff, userMap)).toContain(APPROVAL_NEEDED);
  });

  it("lets approvers finish only from Review", () => {
    expect(stageMoveBlock(task("review"), "done", reviewer, userMap)).toBe("");
    expect(stageMoveBlock(task("in_progress"), "done", manager, userMap)).toBe("A task goes to Done only from Review.");
  });

  it("lets only approvers reopen a Done task", () => {
    expect(stageMoveBlock(task("done"), "in_progress", staff, userMap)).toMatch(/reopen/);
    expect(stageMoveBlock(task("done"), "in_progress", manager, userMap)).toBe("");
  });

  it("keeps unrelated staff from moving a task out of Review", () => {
    expect(stageMoveBlock(task("review"), "in_progress", other, userMap)).toMatch(/out of Review/);
    expect(stageMoveBlock(task("review"), "in_progress", staff, userMap)).toBe("");
  });

  it("lets admins make any move", () => {
    expect(stageMoveBlock(task("todo"), "done", admin, userMap)).toBe("");
    expect(stageMoveBlock(task("done"), "todo", admin, userMap)).toBe("");
  });
});

describe("isReviewerOnly", () => {
  it("is the reviewer who is not the assignee or their manager", () => {
    expect(isReviewerOnly(task("review"), reviewer, userMap)).toBe(true);
    expect(isReviewerOnly(task("review", { reviewer_id: "m" }), manager, userMap)).toBe(false);
    expect(isReviewerOnly(task("review"), staff, userMap)).toBe(false);
    expect(isReviewerOnly(task("review", { reviewer_id: "a" }), admin, userMap)).toBe(false);
  });

  it("lets that reviewer move the task only once it is in Review or Done", () => {
    expect(stageMoveBlock(task("todo"), "in_progress", reviewer, userMap)).toMatch(/only once it is in Review/);
    expect(stageMoveBlock(task("review"), "in_progress", reviewer, userMap)).toBe("");
    expect(stageMoveBlock(task("done"), "in_progress", reviewer, userMap)).toBe("");
  });
});

describe("moveNeedsReason", () => {
  it("asks for a reason only when someone else sends the task back from Review", () => {
    expect(moveNeedsReason(task("review"), "in_progress", reviewer)).toBe(true);
    expect(moveNeedsReason(task("review"), "todo", admin)).toBe(true);
    expect(moveNeedsReason(task("review"), "done", reviewer)).toBe(false);
    expect(moveNeedsReason(task("review"), "in_progress", staff)).toBe(false);
    expect(moveNeedsReason(task("in_progress"), "todo", reviewer)).toBe(false);
  });
});

describe("startStages", () => {
  it("keeps staff from creating a task as Done", () => {
    const stages = ["todo", "in_progress", "review", "done", "blocked"];
    expect(startStages(stages, staff)).not.toContain("done");
    expect(startStages(stages, admin)).toContain("done");
  });
});

describe("categories", () => {
  const today = "2026-12-29";
  const tasks = [
    { id: 1, category: "Designs", status: "todo" },
    { id: 2, category: "designs ", status: "in_progress", deadline: "2026-12-01" },
    { id: 3, category: "Designs", status: "done" },
    { id: 4, category: "Menu", status: "review" },
    { id: 5, category: "Signage", status: "todo" },
    { id: 6, status: "todo" },
  ];

  it("offers the defaults, then categories in use", () => {
    const options = categoryOptions(tasks);
    expect(options.slice(0, 3)).toEqual(["Designs", "Posters", "Menu"]);
    expect(options.at(-1)).toBe("Signage");
    expect(options.filter((name) => name.toLowerCase() === "designs")).toHaveLength(1);
  });

  it("counts pending tasks (not Done) and overdue ones per category", () => {
    const chips = categoryChips(tasks, today);
    expect(chips).toEqual([
      { value: "Designs", label: "Designs", pending: 2, overdue: 1 },
      { value: "Menu", label: "Menu", pending: 1, overdue: 0 },
      { value: "Signage", label: "Signage", pending: 1, overdue: 0 },
      { value: NO_CATEGORY, label: "No category", pending: 1, overdue: 0 },
    ]);
  });

  it("filters by category, ignoring capitals and spaces", () => {
    expect(tasks.filter((item) => inCategory(item, "Designs")).map((item) => item.id)).toEqual([1, 2, 3]);
    expect(tasks.filter((item) => inCategory(item, NO_CATEGORY)).map((item) => item.id)).toEqual([6]);
    expect(tasks.filter((item) => inCategory(item, ALL_CATEGORIES))).toHaveLength(6);
  });
});

describe("describeStageEvent", () => {
  const users = { r: { full_name: "Riya" }, a: { full_name: "Asha" } };
  it("names approvals, send-backs and admin self-finishes", () => {
    expect(describeStageEvent({ actor_id: "r", actor_role: "reviewer", from_status: "review", to_status: "done" }, users).action).toBe("Approved: Review → Done");
    expect(describeStageEvent({ actor_id: "r", actor_role: "reviewer", from_status: "review", to_status: "in_progress", note: "Fix logo" }, users))
      .toMatchObject({ action: "Sent back: Review → In Progress", who: "Riya", role: "Reviewer", note: "Fix logo" });
    expect(describeStageEvent({ actor_id: "a", actor_role: "admin", from_status: "todo", to_status: "done", self_finished: true }, users).flag).toBe("No separate review");
    expect(describeStageEvent({ actor_id: null, actor_role: "system", from_status: null, to_status: "todo" }, users)).toMatchObject({ action: "Created in To Do", who: "Automatic" });
  });
});

describe("task approval migration", () => {
  const sql = readFileSync(resolve(__dirname, "../../supabase/migrations", TASK_APPROVAL_MIGRATION), "utf8");

  it("is listed in the schema check", () => {
    expect(REQUIRED_SCHEMA[TASK_APPROVAL_MIGRATION]).toEqual(expect.arrayContaining([
      "table:task_stage_events", "function:can_approve_task", "trigger:agency_records_enforce_task_stage_rules",
    ]));
    for (const item of REQUIRED_SCHEMA[TASK_APPROVAL_MIGRATION]) expect(sql).toContain(item.split(":")[1]);
  });

  it("uses the same refusal wording the board shows", () => {
    expect(sql).toContain(APPROVAL_NEEDED);
    expect(sql).toContain("A task goes to Done only from Review.");
  });

  it("restates only the update rule, word for word from 20270117000000 except the Task branch", () => {
    expect(sql.match(/create policy agency_records_\w+/gi)).toEqual(["create policy agency_records_update_member"]);
    const strip = (text) => text.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
    const policy = (text) => {
      const start = text.indexOf("drop policy if exists agency_records_update_member on public.agency_records;");
      return strip(text.slice(start, text.indexOf("\n  );\n", start) + 6));
    };
    const before = policy(readFileSync(resolve(__dirname, "../../supabase/migrations/20270117000000_client_requests.sql"), "utf8"));
    const now = policy(sql);
    const usingBefore = "entity = 'Task' and public.is_agency_team_task_assignment(payload ->> 'assigned_to') )";
    const usingNow = "entity = 'Task' and ( public.is_agency_team_task_assignment(payload ->> 'assigned_to') or payload ->> 'reviewer_id' = auth.uid()::text ) )";
    const checkBefore = "entity = 'Task' and public.is_agency_team_task_assignment(payload ->> 'assigned_to') and ( nullif(payload ->> 'reviewer_id', '') is null or public.is_agency_team_task_assignment(payload ->> 'reviewer_id') ) )";
    const checkNow = "entity = 'Task' and ( ( public.is_agency_team_task_assignment(payload ->> 'assigned_to') and ( nullif(payload ->> 'reviewer_id', '') is null or public.is_agency_team_task_assignment(payload ->> 'reviewer_id') or public.task_reviewer_unchanged(record_id, payload ->> 'reviewer_id') ) ) or ( payload ->> 'reviewer_id' = auth.uid()::text and public.task_reviewer_unchanged(record_id, auth.uid()::text) ) ) )";
    expect(now).toContain(usingNow);
    expect(now).toContain(checkNow);
    // Put the old branches back: what is left must be the 20270117000000 rule exactly.
    expect(now.replace(usingNow, usingBefore).replace(checkNow, checkBefore)).toBe(before);
  });

  it("writes history after the save, not before", () => {
    expect(sql).toMatch(/after insert or update on public\.agency_records\s+for each row\s+when \(new\.entity = 'Task'\)\s+execute function public\.record_task_stage_change\(\)/);
    const before = sql.slice(sql.indexOf("create or replace function public.enforce_task_stage_rules()"), sql.indexOf("drop trigger if exists agency_records_enforce_task_stage_rules"));
    expect(before).not.toMatch(/insert into public\.task_stage_events/);
  });

  it("gives staff no way to write history", () => {
    expect(sql).toMatch(/revoke all on public\.task_stage_events from anon, authenticated;/);
    expect(sql).not.toMatch(/grant (insert|update|delete)[^;]*task_stage_events/i);
  });
});
