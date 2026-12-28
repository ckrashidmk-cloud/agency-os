import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/supabaseClient", () => ({ requireSupabase: () => ({}) }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {} } }));

import {
  countsTowardPlan, customerCanEdit, customerStatusLabel, daysFromTodayInIndia, deliveryWhatsappText, intakeMarks, intakeMode,
  monthInIndia, planUsage, portalLabel, postApprovalWhatsappText, quoteWhatsappText, requestTab, suggestStraightToTask, taskFromRequest,
} from "./clientRequests";

describe("tabs on Client requests", () => {
  it("puts each request in one tab; drafts are the client's own and not shown", () => {
    expect(requestTab({ status: "draft" })).toBe("");
    expect(requestTab({ status: "submitted" })).toBe("new");
    expect(requestTab({ status: "quoted", quote_decision: "pending" })).toBe("quoted");
    expect(requestTab({ status: "quoted", quote_decision: "accepted" })).toBe("quoted");
    expect(requestTab({ status: "quoted", quote_decision: "accepted", project_id: "p" })).toBe("in_progress");
    // A declined quote stays in Quoted, with "Revise quote".
    expect(requestTab({ status: "quote_declined" })).toBe("quoted");
    expect(requestTab({ status: "in_progress" })).toBe("in_progress");
    expect(requestTab({ status: "delivered" })).toBe("delivered");
    expect(requestTab({ status: "not_taken_up" })).toBe("closed");
  });
});

describe("what the customer sees", () => {
  it("uses simple words: Received, Quote ready, In progress, Delivered, Not taken up", () => {
    expect(customerStatusLabel({ status: "submitted" })).toBe("Received");
    expect(customerStatusLabel({ status: "quoted", quote_decision: "pending" })).toBe("Quote ready");
    expect(customerStatusLabel({ status: "quoted", quote_decision: "accepted" })).toBe("In progress");
    expect(customerStatusLabel({ status: "in_progress" })).toBe("In progress");
    expect(customerStatusLabel({ status: "delivered" })).toBe("Delivered");
    expect(customerStatusLabel({ status: "not_taken_up" })).toBe("Not taken up");
    expect(customerStatusLabel({ status: "quote_declined" })).toBe("Not taken up");
  });
  it("cannot edit once work has started", () => {
    expect(customerCanEdit({ status: "submitted" })).toBe(true);
    expect(customerCanEdit({ status: "in_progress" })).toBe(false);
    expect(customerCanEdit({ status: "quoted" })).toBe(false);
  });
});

describe("jobs included each month", () => {
  const client = { id: "c1", intake_monthly_jobs: "3" };
  const intake = (over) => ({ client_id: "c1", month: "2026-12", task_id: "t", outcome: "task", extra: false, repeat: false, ...over });

  it("counts requests that became a task, by the Indian-time month; not extras, repeats or Not taken up", () => {
    const intakes = [
      intake({}),
      intake({ outcome: "task" }),
      intake({ extra: true }),
      intake({ repeat: true }),
      intake({ outcome: "not_taken_up" }),
      intake({ task_id: "" }),
      intake({ month: "2026-11" }),
      intake({ client_id: "c2" }),
    ];
    expect(planUsage(client, intakes, "2026-12")).toEqual({ used: 2, limit: 3, label: "2 of 3 used this month", full: false });
    expect(planUsage({ ...client, intake_monthly_jobs: "2" }, intakes, "2026-12").full).toBe(true);
  });
  it("no limit: nothing to show", () => {
    expect(planUsage({ id: "c1", intake_monthly_jobs: "" }, [])).toBeNull();
    expect(planUsage({ id: "c1" }, [])).toBeNull();
  });
  it("the same rule as the database's request_plan_used()", () => {
    expect(countsTowardPlan(intake({}))).toBe(true);
    expect(countsTowardPlan(intake({ extra: true }))).toBe(false);
    expect(countsTowardPlan(intake({ repeat: true }))).toBe(false);
    expect(countsTowardPlan(intake({ outcome: "not_taken_up" }))).toBe(false);
  });
  it("the month is India's: 20:00 UTC on 31 December is already January there", () => {
    expect(monthInIndia(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01");
    expect(monthInIndia(new Date("2026-12-31T18:00:00Z"))).toBe("2026-12");
  });
});

describe("the client setting", () => {
  it("empty means Ask me first", () => {
    expect(intakeMode({})).toBe("ask");
    expect(intakeMode({ intake_mode: "task" })).toBe("task");
    expect(intakeMode({ intake_mode: "weird" })).toBe("ask");
  });
  it("suggests Straight to task for a monthly retainer, never once it is chosen", () => {
    expect(suggestStraightToTask({ budget_type: "monthly", intake_mode: "ask" })).toBe(true);
    expect(suggestStraightToTask({ budget_type: "monthly", intake_mode: "task" })).toBe(false);
    expect(suggestStraightToTask({ budget_type: "fixed", intake_mode: "ask" })).toBe(false);
  });
  it("portal status words; no portal is just 'No portal'", () => {
    expect(portalLabel("none")).toBe("No portal");
    expect(portalLabel(undefined)).toBe("No portal");
    expect(portalLabel("invited")).toBe("Invited");
    expect(portalLabel("active")).toBe("Portal active");
  });
});

describe("marks on a request", () => {
  it("over plan, repeat, a failed task, extra, and a task with no staff member", () => {
    expect(intakeMarks({ outcome: "over_plan" })).toEqual(["Over this month's plan"]);
    expect(intakeMarks({ outcome: "repeat", repeat: true })).toEqual(["Looks like a repeat"]);
    expect(intakeMarks({ outcome: "task_failed" })).toEqual(["Task could not be made by itself"]);
    expect(intakeMarks({ outcome: "task", extra: true }, { status: "todo" })).toEqual(["Extra, not in the plan", "Needs a staff member"]);
    expect(intakeMarks({ outcome: "task" }, { status: "todo", assigned_to: "s1" })).toEqual([]);
    expect(intakeMarks(undefined)).toEqual([]);
  });
});

describe("the task form, filled in from a request", () => {
  it("uses the client's staff member, project and days to finish when no date is given", () => {
    const now = new Date("2026-12-28T20:00:00Z"); // already 29 December in India
    expect(daysFromTodayInIndia(3, now)).toBe("2027-01-01");
    const task = taskFromRequest(
      { id: "j1", title: "Poster", description: "Diwali", client_id: "c1", deadline: "", attachments: [{ key: "j1/a" }] },
      { id: "c1", intake_staff_id: "s1", intake_project_id: "p1", intake_days: "3" },
      [{ id: "s1", status: "active" }],
    );
    expect(task).toMatchObject({ title: "Poster", description: "Diwali", client_id: "c1", project_id: "p1", assigned_to: "s1", job_request_id: "j1", request_files: [{ key: "j1/a" }] });
    expect(task.deadline).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("keeps the client's date, and leaves an inactive staff member out", () => {
    const task = taskFromRequest({ id: "j1", title: "x", client_id: "c1", deadline: "2027-01-10" }, { intake_staff_id: "s1", intake_days: "3" }, [{ id: "s1", status: "inactive" }]);
    expect(task.deadline).toBe("2027-01-10");
    expect(task.assigned_to).toBe("");
  });
});

describe("messages to copy for WhatsApp", () => {
  it("a quote: title, amount and notes", () => {
    const text = quoteWhatsappText({ title: "Menu card", quote_amount: 4500, currency: "INR", quote_notes: "Two rounds of changes" });
    expect(text).toContain("Quote: Menu card");
    expect(text).toMatch(/Amount: ₹\s?4,500/);
    expect(text).toContain("Two rounds of changes");
  });
  it("a delivery and a post approval, never mentioning the portal", () => {
    const delivery = deliveryWhatsappText({ title: "Logo" }, "Files attached");
    const post = postApprovalWhatsappText({ caption: "Happy new year!" });
    expect(delivery).toContain("Your work is ready: Logo");
    expect(delivery).toContain("Files attached");
    expect(post).toContain("Happy new year!");
    expect(post).toContain("reply YES");
    expect(`${delivery}${post}`).not.toMatch(/portal/i);
  });
});
