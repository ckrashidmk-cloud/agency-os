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

describe("payments due", () => {
  const scheduled = {
    id: "i1", status: "sent", currency: "INR", due_date: "2027-01-31", subtotal: 10000, total_amount: 10000, balance_due: 10000, tax_amount: 0,
    payment_schedule: [
      { label: "Advance", percent: 50, amount: null, due_date: "2026-12-01" },
      { label: "Final", percent: 50, amount: null, due_date: "2027-01-31" },
    ],
  };
  const base = { tasks: [], posts: [], timeLogs: [], invitations: [], proposals: [] };

  it("counts invoices whose next scheduled part is due, for admins, with a link to them", () => {
    const due = needsAttention({ isAdmin: true, userId: "me", lists: { ...base, invoices: [scheduled], income: [] }, now: NOW });
    expect(due.items).toEqual([{ key: "payments_due", count: 1, label: "1 invoice has a payment due", to: "/invoices?filter=payments_due" }]);
    // Once the advance is paid, the next part is not due until January.
    const paid = needsAttention({ isAdmin: true, userId: "me", lists: { ...base, invoices: [scheduled], income: [{ id: "p", invoice_id: "i1", amount: 5000 }] }, now: NOW });
    expect(paid.items).toEqual([]);
  });

  it("is not checked for staff, and says so when payments could not be loaded", () => {
    expect(needsAttention({ isAdmin: false, userId: "me", lists: { ...base }, now: NOW }).unchecked).not.toContain("payments due");
    expect(needsAttention({ isAdmin: true, userId: "me", lists: { ...base, invoices: [scheduled], income: undefined }, now: NOW }).unchecked).toContain("payments due");
  });
});

describe("recurring invoices", () => {
  const schedule = { id: "r1", status: "active", start_date: "2026-09-30", repeat: "monthly", day_of_month: 30, last_period: "2026-09-30" };
  it("shows drafts ready to check and schedules with periods to choose, for admins", () => {
    const invoices = [{ id: "i1", status: "draft", recurring_id: "r1" }, { id: "i2", status: "sent", recurring_id: "r1" }, { id: "i3", status: "draft" }];
    const result = needsAttention({ isAdmin: true, userId: "me", now: NOW, lists: { ...lists, invoices, income: [], recurring: [schedule] } });
    const items = byKey(result);
    expect(items.recurring_drafts).toMatchObject({ count: 1, label: "1 recurring draft is ready to check", to: "/invoices?filter=recurring_drafts" });
    expect(items.recurring_missed).toMatchObject({ count: 1, label: "1 recurring invoice has periods to choose", to: "/recurring-invoices" });
  });

  it("skips the schedule check when they could not be loaded, and never shows it to staff", () => {
    expect(byKey(needsAttention({ isAdmin: true, userId: "me", now: NOW, lists: { ...lists, invoices: [], income: [] } })).recurring_missed).toBeUndefined();
    expect(byKey(needsAttention({ isAdmin: false, userId: "me", now: NOW, lists: { ...lists, recurring: [schedule] } })).recurring_missed).toBeUndefined();
  });
});

describe("salaries due", () => {
  const base = { tasks: [], posts: [], timeLogs: [], invitations: [], proposals: [] };
  const users = [{ id: "u1", full_name: "Anu", role: "user", status: "active", monthly_salary: 30000 }];
  const at = new Date("2026-12-24T06:00:00Z");

  it("admins: approved payslips with a balance, and last month without payslips, link to that month", () => {
    const missing = needsAttention({ isAdmin: true, userId: "me", lists: { ...base, payslips: [], payrollPeople: [], users }, now: at });
    expect(missing.items.find((item) => item.key === "salaries_due")).toEqual({ key: "salaries_due", count: 1, label: "1 salary is due", to: "/payroll?month=2026-11" });
    const unpaid = needsAttention({ isAdmin: true, userId: "me", lists: { ...base, users, payrollPeople: [], payslips: [
      { id: "a", person_key: "user:u1", month: "2026-11", status: "approved", base_salary: 30000 },
    ] }, now: at });
    expect(unpaid.items.find((item) => item.key === "salaries_due")).toMatchObject({ count: 1, to: "/payroll?month=2026-11" });
  });

  it("is not checked before payroll is ready, nor for staff", () => {
    expect(needsAttention({ isAdmin: true, userId: "me", lists: base, now: at }).items.some((item) => item.key === "salaries_due")).toBe(false);
    expect(needsAttention({ isAdmin: false, userId: "u1", lists: { ...base, payslips: [], users }, now: at }).items.some((item) => item.key === "salaries_due")).toBe(false);
  });
});

describe("lead follow-ups", () => {
  const base = { tasks: [], posts: [], timeLogs: [], invitations: [], proposals: [] };
  const at = new Date("2026-12-25T06:00:00Z");
  const leads = [
    { id: "a", stage: "new", owner_id: "me", next_follow_up: "2026-12-25" },
    { id: "b", stage: "contacted", owner_id: "other", next_follow_up: "2026-12-20" },
    { id: "c", stage: "won", owner_id: "other" },
  ];

  it("admins: every follow-up due, and won leads that need a client", () => {
    const items = needsAttention({ isAdmin: true, userId: "admin", lists: { ...base, leads }, now: at }).items;
    expect(items.find((item) => item.key === "lead_follow_ups")).toEqual({ key: "lead_follow_ups", count: 2, label: "2 lead follow-ups are due", to: "/leads?filter=follow_up" });
    expect(items.find((item) => item.key === "won_leads")).toMatchObject({ count: 1, label: "1 won lead needs a client", to: "/leads?stage=won" });
  });

  it("staff: only their own, and never the won-lead check; not checked before leads load", () => {
    const items = needsAttention({ isAdmin: false, userId: "me", lists: { ...base, leads }, now: at }).items;
    expect(items.find((item) => item.key === "lead_follow_ups")).toMatchObject({ count: 1 });
    expect(items.some((item) => item.key === "won_leads")).toBe(false);
    expect(needsAttention({ isAdmin: true, userId: "admin", lists: base, now: at }).items.some((item) => item.key.includes("lead"))).toBe(false);
  });
});

describe("new client requests", () => {
  const base = { tasks: [], posts: [], timeLogs: [], invitations: [], proposals: [] };
  const jobRequests = [
    { id: "1", status: "submitted", source: "link" },
    { id: "2", status: "submitted", source: "whatsapp" },
    { id: "3", status: "quoted", quote_amount: 4000 },
    { id: "5", status: "submitted", project_id: "p1" },
    { id: "4", status: "draft" },
  ];

  it("admins see requests from the link, WhatsApp and the portal that no one has quoted yet", () => {
    const items = needsAttention({ isAdmin: true, userId: "admin", lists: { ...base, jobRequests } }).items;
    expect(items.find((item) => item.key === "new_requests")).toEqual({ key: "new_requests", count: 2, label: "2 new client requests", to: "/client-requests" });
  });

  it("staff don't; and nothing is counted before requests load", () => {
    expect(needsAttention({ isAdmin: false, userId: "me", lists: { ...base, jobRequests } }).items.some((item) => item.key === "new_requests")).toBe(false);
    expect(needsAttention({ isAdmin: true, userId: "admin", lists: base }).items.some((item) => item.key === "new_requests")).toBe(false);
  });
});

describe("bills from recurring expenses", () => {
  const at = new Date("2026-12-23T06:00:00Z");
  const rent = { id: "r1", name: "Rent", category: "rent", amount: 30000, currency: "INR", amount_type: "fixed", repeat: "monthly", first_due_date: "2026-11-20", tracking_from: "2026-11-01", status: "active", pauses: [], skipped_periods: [] };
  const net = { ...rent, id: "r2", name: "Internet", category: "utilities", first_due_date: "2026-12-28" };

  it("admins: bills due in 7 days and overdue bills, linking to This month", () => {
    const result = needsAttention({ isAdmin: true, userId: "me", lists: { ...lists, recurringExpenses: [rent, net], expenses: [] }, now: at });
    expect(byKey(result).bills_due_soon).toEqual({ key: "bills_due_soon", count: 1, label: "Bills due in 7 days: 1", to: "/recurring-expenses?tab=this-month" });
    expect(byKey(result).bills_overdue).toMatchObject({ count: 2, label: "Overdue bills: 2" });
  });

  it("a paid date is not overdue", () => {
    const paid = [{ id: "x", recurring_expense_id: "r1", recurring_period: "2026-11-20", amount: 30000 }];
    const result = needsAttention({ isAdmin: true, userId: "me", lists: { ...lists, recurringExpenses: [rent], expenses: paid }, now: at });
    expect(byKey(result).bills_overdue.count).toBe(1);
  });

  it("staff never see them, and nothing is claimed when the lists did not load", () => {
    const staff = needsAttention({ isAdmin: false, userId: "me", lists: { ...lists, recurringExpenses: [rent], expenses: [] }, now: at });
    expect(byKey(staff).bills_overdue).toBeUndefined();
    const noExpenses = needsAttention({ isAdmin: true, userId: "me", lists: { ...lists, recurringExpenses: [rent] }, now: at });
    expect(noExpenses.unchecked).toEqual(expect.arrayContaining(["bills due soon", "overdue bills"]));
  });
});

describe("tasks from client requests that need a staff member", () => {
  const tasks = [
    { id: "a", job_request_id: "j1", status: "todo" },
    { id: "b", job_request_id: "j2", status: "todo", assigned_to: "s1" },
    { id: "c", job_request_id: "j3", status: "done" },
    { id: "d", status: "todo" },
  ];
  it("admins see 'Needs a staff member' for unassigned, unfinished request tasks only", () => {
    const item = needsAttention({ isAdmin: true, userId: "admin", lists: { tasks, posts: [], timeLogs: [], invitations: [], proposals: [] } }).items.find((entry) => entry.key === "needs_staff");
    expect(item).toMatchObject({ count: 1, label: "Needs a staff member: 1", to: "/client-requests?tab=in_progress" });
  });
  it("staff never see it", () => {
    expect(needsAttention({ isAdmin: false, userId: "s1", lists: { tasks } }).items.some((entry) => entry.key === "needs_staff")).toBe(false);
  });
});
