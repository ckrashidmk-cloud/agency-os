// The "Needs attention" counts on the Dashboard. Admins see the whole workspace;
// staff see only their own work. Each item links to the page, filtered.
import { isNewClientRequest } from "@/lib/requestRules";

/** A task made from a client's request that nobody is doing. */
export const needsStaffMember = (task) => Boolean(task?.job_request_id) && !task.assigned_to && !["done", "delivered"].includes(task.status);
import { taskNeedsClient } from "@/lib/taskClient";
import { isAssignedTo, postStage } from "@/lib/postRules";
import { LONG_TIMER_MINUTES } from "@/components/TimerNotices";
import { effectiveStatus, isRealProposal, needsFollowUp } from "@/lib/proposals";
import { isBeforeToday, todayISO } from "@/lib/format";
import { paymentsDue } from "@/lib/payments";
import { isRecurringDraft, missedPeriods } from "@/lib/recurring";
import { payrollPeople, salariesDue } from "@/lib/payroll";
import { followUpsDue, wonWithoutClient } from "@/lib/leads";
import { billsDueSoon, overdueBills } from "@/lib/recurringExpenses";
import { expiredStaffInvitations } from "@/lib/invitationHistory";

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** Minutes a running timer has been going, or 0 when it is stopped. */
export function runningMinutes(log, now = new Date()) {
  if (!log?.start_time || log.end_time) return 0;
  const started = Date.parse(log.start_time);
  return Number.isNaN(started) ? 0 : Math.max(0, (now.getTime() - started) / 60000);
}

export function isLongRunningTimer(log, now = new Date()) {
  return runningMinutes(log, now) > LONG_TIMER_MINUTES;
}

/** `today` is "yyyy-MM-dd" in the workspace timezone. */
export function isOverdueTask(task, today = todayISO()) {
  return Boolean(task?.deadline) && task.status !== "done" && isBeforeToday(task.deadline, today);
}

export function isAwaitingApproval(post) {
  return ["internal_review", "client_approval"].includes(postStage(post));
}

/**
 * @param {object} input
 * @param {boolean} input.isAdmin
 * @param {string} input.userId
 * @param {Record<string, unknown[]|undefined>} input.lists tasks, posts, timeLogs, invitations, proposals.
 *   proposals and invitations are checked for admins only.
 *   A list that is undefined could not be loaded; its item is reported in `unchecked`.
 * @returns {{ items: {key, count, label, to}[], unchecked: string[] }}
 *   `items` holds only checks with something to do.
 */
export function needsAttention({ isAdmin, userId, lists, projectMap = {}, now = new Date() }) {
  const mine = isAdmin ? () => true : (task) => task.assigned_to === userId;
  const forMe = isAdmin ? "" : "&assignee=me";
  const today = todayISO(now);
  const checks = [
    {
      key: "overdue", list: "tasks", what: "overdue tasks",
      count: (tasks) => tasks.filter((task) => mine(task) && isOverdueTask(task, today)).length,
      label: (count) => plural(count, "overdue task", "overdue tasks"),
      to: `/tasks?filter=overdue${forMe}`,
    },
    {
      key: "needs_client", list: "tasks", what: "tasks needing a client",
      count: (tasks) => tasks.filter((task) => mine(task) && taskNeedsClient(task, projectMap)).length,
      label: (count) => plural(count, "task needs a client", "tasks need a client"),
      to: `/tasks?filter=needs_client${forMe}`,
    },
    {
      key: "approval", list: "posts", what: "posts waiting for approval",
      count: (posts) => posts.filter((post) => (isAdmin || isAssignedTo(post, userId)) && isAwaitingApproval(post)).length,
      label: (count) => plural(count, "post waiting for approval", "posts waiting for approval"),
      to: "/content-calendar?stage=approval",
    },
    {
      key: "long_timers", list: "timeLogs", what: "long timers",
      count: (logs) => logs.filter((log) => (isAdmin || log.user_id === userId) && isLongRunningTimer(log, now)).length,
      label: (count) => plural(count, "timer running over 4 hours", "timers running over 4 hours"),
      to: "/time?running=long",
    },
    ...(isAdmin ? [{
      key: "expired_invitations", list: "invitations", what: "staff invitations",
      // Same rule as the Staff page list: one replaced by a newer invitation or an
      // active account is in history there, so it is not counted here either.
      count: (invitations) => expiredStaffInvitations(invitations, (email) => Boolean(lists.activeStaffEmails?.has(email))).length,
      label: (count) => plural(count, "staff invitation has expired", "staff invitations have expired"),
      to: "/staff?invitations=expired",
    }] : []),
    ...(isAdmin && lists.proposals !== null ? [{
      key: "proposal_follow_up", list: "proposals", what: "proposal follow-ups",
      count: (proposals) => proposals.filter((proposal) => isRealProposal(proposal) && needsFollowUp(proposal, today)).length,
      label: (count) => plural(count, "proposal needs a follow-up", "proposals need a follow-up"),
      to: "/proposals?filter=follow_up",
    }, {
      key: "proposal_expired", list: "proposals", what: "expired proposals",
      count: (proposals) => proposals.filter((proposal) => isRealProposal(proposal) && effectiveStatus(proposal, today) === "expired").length,
      label: (count) => plural(count, "proposal has expired", "proposals have expired"),
      to: "/proposals?filter=expired",
    }] : []),
    ...(isAdmin && "invoices" in lists ? [{
      key: "payments_due", list: "invoices", needs: "income", what: "payments due",
      count: (invoices) => paymentsDue(invoices, lists.income, today).length,
      label: (count) => plural(count, "invoice has a payment due", "invoices have a payment due"),
      to: "/invoices?filter=payments_due",
    }, {
      key: "recurring_drafts", list: "invoices", what: "recurring drafts",
      count: (invoices) => invoices.filter(isRecurringDraft).length,
      label: (count) => plural(count, "recurring draft is ready to check", "recurring drafts are ready to check"),
      to: "/invoices?filter=recurring_drafts",
    }] : []),
    // Only when payslips loaded (they need the database update).
    ...(isAdmin && Array.isArray(lists.payslips) ? [(() => {
      const due = salariesDue({ payslips: lists.payslips, people: payrollPeople(lists.users || [], lists.payrollPeople || []), today });
      const month = due.missingMonth || due.unpaid[0]?.month || "";
      return {
        key: "salaries_due", list: "payslips", needs: "users", what: "salaries due",
        count: () => due.count,
        label: (count) => plural(count, "salary is due", "salaries are due"),
        to: month ? `/payroll?month=${month}` : "/payroll",
      };
    })()] : []),
    // Only when leads loaded (they need the database update). Staff: their own leads.
    ...(Array.isArray(lists.leads) ? [{
      key: "lead_follow_ups", list: "leads", what: "lead follow-ups",
      count: (leads) => {
        const due = followUpsDue(leads, { today, userId, isAdmin });
        return due.today.length + due.overdue.length;
      },
      label: (count) => plural(count, "lead follow-up is due", "lead follow-ups are due"),
      to: "/leads?filter=follow_up",
    }] : []),
    ...(isAdmin && Array.isArray(lists.leads) ? [{
      key: "won_leads", list: "leads", what: "won leads",
      count: (leads) => wonWithoutClient(leads).length,
      label: (count) => plural(count, "won lead needs a client", "won leads need a client"),
      to: "/leads?stage=won",
    }] : []),
    // Requests from the link, pasted from WhatsApp or sent in the portal, not yet quoted.
    ...(isAdmin && Array.isArray(lists.jobRequests) ? [{
      key: "new_requests", list: "jobRequests", what: "client requests",
      count: (jobs) => jobs.filter(isNewClientRequest).length,
      label: (count) => plural(count, "new client request", "new client requests"),
      to: "/client-requests",
    }] : []),
    // A task made from a client's request whose default staff member was missing or inactive.
    ...(isAdmin ? [{
      key: "needs_staff", list: "tasks", what: "tasks needing a staff member",
      count: (tasks) => tasks.filter(needsStaffMember).length,
      label: (count) => `Needs a staff member: ${count}`,
      to: "/client-requests?tab=in_progress",
    }] : []),
    // Recurring expenses (bills, not salaries), only when they and the expenses loaded.
    ...(isAdmin && Array.isArray(lists.recurringExpenses) ? [{
      key: "bills_due_soon", list: "recurringExpenses", needs: "expenses", what: "bills due soon",
      count: (items) => billsDueSoon(items, lists.expenses, today).length,
      label: (count) => `Bills due in 7 days: ${count}`,
      to: "/recurring-expenses?tab=this-month",
    }, {
      key: "bills_overdue", list: "recurringExpenses", needs: "expenses", what: "overdue bills",
      count: (items) => overdueBills(items, lists.expenses, today).length,
      label: (count) => `Overdue bills: ${count}`,
      to: "/recurring-expenses?tab=this-month",
    }] : []),
    // Only when the schedules loaded (they need the database update).
    ...(isAdmin && Array.isArray(lists.recurring) ? [{
      key: "recurring_missed", list: "recurring", what: "recurring invoices",
      count: (schedules) => missedPeriods(schedules, today).length,
      label: (count) => plural(count, "recurring invoice has periods to choose", "recurring invoices have periods to choose"),
      to: "/recurring-invoices",
    }] : []),
  ];

  const items = [];
  const unchecked = [];
  for (const check of checks) {
    const list = lists[check.list];
    if (!Array.isArray(list) || (check.needs && !Array.isArray(lists[check.needs]))) {
      unchecked.push(check.what);
      continue;
    }
    const count = check.count(list);
    if (count > 0) items.push({ key: check.key, count, label: check.label(count), to: check.to });
  }
  return { items, unchecked };
}
