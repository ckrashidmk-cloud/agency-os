import { db } from "@/lib/dataClient";
import React, { useCallback, useEffect, useState } from "react";


import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { formatCurrency, formatDuration, formatDate, addDaysISO, todayISO } from "@/lib/format";
import { missingRateNotices, recordCurrency, sumOpenBalances } from "@/lib/money";
import { invoicePaymentState } from "@/lib/payments";
import MissingRateNotice from "@/components/MissingRateNotice";
import {
  FolderKanban, Receipt, Clock, Users, AlertTriangle, CheckCircle2, CalendarDays, Hourglass,
  UserRoundX, Timer, MailWarning, ChevronRight, CalendarClock,
} from "lucide-react";
import { Link } from "react-router-dom";
import LateBadge from "@/components/content/LateBadge";
import { contentDashboardCounts, lateReason, postStage, stageLabel } from "@/lib/postRules";
import { isOverdueTask, needsAttention } from "@/lib/attention";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { staffInvitationService } from "@/lib/staffInvitationService";
import { activeStaffEmails } from "@/lib/invitationHistory";
import { unbilledMinutes } from "@/lib/invoicedTime";
import { countsInTotals, displayNumber } from "@/lib/invoices";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { PAYROLL_MIGRATION, payrollPeople } from "@/lib/payroll";
import { LEADS_MIGRATION } from "@/lib/leads";
import { RECURRING_EXPENSE_MIGRATION, thisMonth } from "@/lib/recurringExpenses";
import { BackupReminder } from "@/components/settings/BackupPanel";

const ATTENTION_ICONS = {
  overdue: AlertTriangle,
  needs_client: UserRoundX,
  approval: Hourglass,
  long_timers: Timer,
  expired_invitations: MailWarning,
  bills_due_soon: CalendarClock,
  bills_overdue: CalendarClock,
};

/** Counts that link to the filtered page; one line when there is nothing to do. */
function NeedsAttention({ loading, items, unchecked }) {
  return (
    <section aria-labelledby="needs-attention-heading" className="mb-6 rounded-xl border bg-card p-4">
      <h2 id="needs-attention-heading" className="mb-2 font-heading text-base font-semibold">Needs attention</h2>
      {loading ? (
        <ListSkeleton rows={2} label="Checking what needs attention" className="border-0 p-0" />
      ) : (
        <>
          {items.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {items.map(({ key, label, to }) => {
                const Icon = ATTENTION_ICONS[key] || AlertTriangle;
                return (
                  <li key={key}>
                    <Link
                      to={to}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-950/70"
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {label}
                      <ChevronRight className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : unchecked.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              All caught up
            </p>
          ) : null}
          {/* Never claim "All caught up" for checks that could not run. */}
          {unchecked.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">Couldn’t check {unchecked.join(", ")}. Use Retry above.</p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * A titled box. With nothing to list it shrinks to one line, so empty boxes stay small.
 */
function Panel({ title, action, loading, failed, empty, emptyText, className = "", children }) {
  if (!loading && !failed && empty) {
    return (
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 ${className}`}>
        <h2 className="font-heading text-sm font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      </div>
    );
  }
  return (
    <div className={`rounded-xl border p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {loading ? <ListSkeleton rows={3} label={`Loading ${title.toLowerCase()}`} className="border-0 p-0" />
        : failed ? <p className="text-sm text-muted-foreground">{title} couldn’t be loaded. Use Retry above.</p>
          : children}
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const lookups = useLookups();
  const { isModuleEnabled } = useWorkspaceSettings();
  const isAdmin = user?.role === "admin";
  const [data, setData] = useState({
    projects: [], tasks: [], invoices: [], income: [], timeLogs: [], users: [], posts: [], invitations: [], loaded: false, loadedKeys: [],
  });

  const [loadFailures, setLoadFailures] = useState([]);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    setRetrying(true);
    try {
      const { values, failed } = await loadSettled({
        projects: { label: "Projects", load: () => db.entities.Project.list() },
        // Enough tasks for the attention counts to be right, as on the Tasks page.
        tasks: { label: "Tasks", load: () => db.entities.Task.list("-created_date") },
        timeLogs: { label: "Time logs", load: () => db.entities.TimeLog.list("-created_date") },
        // Staff are only sent the posts they may see; the counts use the ones assigned to them.
        posts: { label: "Content posts", load: () => db.entities.SocialPost.list() },
        // Invoices, the full team list and invitations are admin-only.
        ...(isAdmin ? {
          invoices: { label: "Invoices", load: () => db.entities.Invoice.list() },
          // Payments (Income linked to invoices) give each invoice's live balance.
          income: { label: "Payments", load: () => db.entities.Income.list("-date_received") },
          users: { label: "Team members", load: () => db.entities.User.list() },
          invitations: { label: "Staff invitations", load: () => staffInvitationService.list() },
          ...(isModuleEnabled("proposals") ? { proposals: { label: "Proposals", load: () => db.entities.Proposal.list("-created_date") } } : {}),
        } : {}),
      });
      // Keep previously loaded lists when a retry fails for one of them.
      setData((current) => ({
        ...current,
        ...values,
        loaded: true,
        loadedKeys: [...new Set([...current.loadedKeys, ...Object.keys(values)])],
      }));
      setLoadFailures(failed);
    } finally {
      setRetrying(false);
    }
  }, [isAdmin]);

  useEffect(() => { load(); }, [load]);

  // Recurring schedules, for "periods to choose". Best effort: never a load error.
  const [recurring, setRecurring] = useState(undefined);
  useEffect(() => {
    if (!isAdmin || !isModuleEnabled("invoices")) return undefined;
    let active = true;
    db.entities.RecurringInvoice.list("-created_date")
      .then((rows) => { if (active) setRecurring(rows || []); })
      .catch((error) => { console.warn("Recurring invoices could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin]);

  // Sign-in details of each person, so the expired-invitations count matches the
  // Staff page. Best effort: without them, the count uses the User records alone.
  const [members, setMembers] = useState([]);
  useEffect(() => {
    if (!isAdmin) return undefined;
    let active = true;
    Promise.resolve()
      .then(() => staffInvitationService.listMembers())
      .then((rows) => { if (active) setMembers(Array.isArray(rows) ? rows : []); })
      .catch((error) => { console.warn("Staff accounts could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin]);

  // Payslips and people without a login, for "Salaries due". Best effort, like the
  // schedules: they need the payroll database update, so never a load error.
  const [payroll, setPayroll] = useState(undefined);
  const payrollReady = useMigrationReady(isAdmin ? user?.id : null, PAYROLL_MIGRATION).state === "ready";
  useEffect(() => {
    if (!isAdmin || !payrollReady || !isModuleEnabled("payroll")) return undefined;
    let active = true;
    Promise.all([db.entities.Payslip.list("-month"), db.entities.PayrollPerson.list()])
      .then(([payslips, people]) => { if (active) setPayroll({ payslips: payslips || [], people: people || [] }); })
      .catch((error) => { console.warn("Payroll could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin, payrollReady]);

  // Leads, for follow-ups due. Best effort: they need the leads database update.
  const [leads, setLeads] = useState(undefined);
  const leadsReady = useMigrationReady(user?.id, LEADS_MIGRATION).state === "ready";
  useEffect(() => {
    if (!leadsReady || !isModuleEnabled("leads")) return undefined;
    let active = true;
    db.entities.Lead.list("-created_date")
      .then((rows) => { if (active) setLeads(rows || []); })
      .catch((error) => { console.warn("Leads could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [leadsReady]);

  // Recurring expenses and the expenses that pay them, for "To pay this month" and
  // the bill reminders. Best effort: they need the database update.
  const [bills, setBills] = useState(undefined);
  const billsReady = useMigrationReady(isAdmin ? user?.id : null, RECURRING_EXPENSE_MIGRATION).state === "ready";
  useEffect(() => {
    if (!isAdmin || !billsReady || !isModuleEnabled("financials")) return undefined;
    let active = true;
    Promise.all([db.entities.RecurringExpense.list("-created_date"), db.entities.Expense.list("-date_incurred")])
      .then(([items, expenses]) => { if (active) setBills({ items: items || [], expenses: expenses || [] }); })
      .catch((error) => { console.warn("Recurring expenses could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin, billsReady]);

  // Client requests, for "new client requests". Best effort, like the schedules.
  const [jobRequests, setJobRequests] = useState(undefined);
  useEffect(() => {
    if (!isAdmin) return undefined;
    let active = true;
    db.entities.JobRequest.list("-created_date")
      .then((rows) => { if (active) setJobRequests(rows || []); })
      .catch((error) => { console.warn("Client requests could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin]);

  // Until a list has loaded, its numbers are unknown: show a placeholder, not 0.
  const loadingFirst = !data.loaded;
  const has = (key) => data.loadedKeys.includes(key);
  const statState = (...keys) => ({ loading: loadingFirst, unavailable: !loadingFirst && !keys.every(has) });
  const nothingLoaded = data.loaded && data.loadedKeys.length === 0;
  const errorPanel = <LoadErrorPanel what="the dashboard" onRetry={load} retrying={retrying} className="mt-4" />;

  const listIfLoaded = (key) => (has(key) ? data[key] || [] : undefined);
  const activeStaffEmailList = isAdmin && has("users") ? activeStaffEmails(data.users || [], members) : undefined;
  const attention = needsAttention({
    isAdmin,
    userId: user?.id,
    projectMap: lookups.projectMap,
    lists: {
      tasks: listIfLoaded("tasks"),
      posts: listIfLoaded("posts"),
      timeLogs: listIfLoaded("timeLogs"),
      invitations: listIfLoaded("invitations"),
      activeStaffEmails: activeStaffEmailList,
      ...(isAdmin ? { invoices: listIfLoaded("invoices"), income: listIfLoaded("income"), recurring } : {}),
      ...(isAdmin && payroll ? { payslips: payroll.payslips, payrollPeople: payroll.people, users: listIfLoaded("users") } : {}),
      ...(leads ? { leads } : {}),
      ...(isAdmin && bills ? { recurringExpenses: bills.items, expenses: bills.expenses } : {}),
      ...(jobRequests ? { jobRequests } : {}),
      // null: the proposals module is off, so there is nothing to check.
      proposals: isModuleEnabled("proposals") ? listIfLoaded("proposals") : null,
    },
  });
  const attentionSection = <NeedsAttention loading={loadingFirst} items={attention.items} unchecked={attention.unchecked} />;

  const activeProjects = data.projects.filter((p) => p.status === "active");
  // What is still owed: each open invoice's balance after its payments and TDS.
  // Proformas and templates are never counted.
  const pending = sumOpenBalances(data.invoices.filter(countsInTotals), data.income);
  const pendingInvoices = pending.open;
  // Billable time not on an invoice and not marked as already invoiced.
  const unbilled = unbilledMinutes(data.timeLogs, {
    taskMap: Object.fromEntries(data.tasks.map((task) => [task.id, task])),
    projectMap: lookups.projectMap,
    clientMap: lookups.clientMap,
  });
  // In the workspace currency; invoices in another currency without a rate are left out.
  const pendingAmount = pending.total;
  const pendingNotices = missingRateNotices(pending.missing, { one: "invoice", many: "invoices" });
  const overdueTasks = data.tasks.filter((t) => isOverdueTask(t));

  // Staff currently working = time logs with start but no end today
  const workingNow = new Set(
    data.timeLogs.filter((l) => l.start_time && !l.end_time).map((l) => l.user_id)
  );

  if (!isAdmin) {
    // Staff dashboard: show their own stats
    const myTasks = data.tasks.filter((t) => t.assigned_to === user?.id);
    const myActive = myTasks.filter((t) => t.status !== "done");
    const myTime = data.timeLogs.filter((l) => l.user_id === user?.id);
    const myHours = myTime.reduce((s, l) => s + (l.duration_minutes || 0), 0);
    return (
      <div>
        <PageHeader title="Dashboard" description="Your work at a glance" />
        {nothingLoaded ? errorPanel : <>
        <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={retrying} />
        {attentionSection}
        <SummaryRow label="My summary" focusable className="sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="My Tasks" value={myTasks.length} icon={FolderKanban} {...statState("tasks")} />
          <StatCard label="In Progress" value={myTasks.filter((t) => t.status === "in_progress").length} icon={Clock} tone="primary" {...statState("tasks")} />
          <StatCard label="Completed" value={myTasks.filter((t) => t.status === "done").length} icon={CheckCircle2} tone="success" {...statState("tasks")} />
          <StatCard label="Hours Logged" value={formatDuration(myHours)} icon={Clock} {...statState("timeLogs")} />
        </SummaryRow>
        <Panel title="My Active Tasks" className="mt-6" loading={loadingFirst} failed={!has("tasks")} empty={myActive.length === 0} emptyText="No active tasks">
          <div className="space-y-2">
            {myActive.slice(0, 10).map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.title}</p>
                  {lookups.projectMap[t.project_id]?.name && <p className="truncate text-xs text-muted-foreground">{lookups.projectMap[t.project_id].name}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <PriorityBadge priority={t.priority} />
                  <StatusBadge status={t.status} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
        </>}
      </div>
    );
  }

  const todayStr = todayISO();
  // Expected costs only: never part of any income, expense or profit total.
  const toPay = bills ? thisMonth({
    items: bills.items,
    expenses: bills.expenses,
    ...(payroll && has("users") ? { people: payrollPeople(data.users || [], payroll.people), payslips: payroll.payslips } : {}),
    today: todayStr,
  }) : null;
  // The Sunday ending this week (weeks start on Monday).
  const weekEnd = addDaysISO(todayStr, (7 - new Date(`${todayStr}T00:00:00Z`).getUTCDay()) % 7);
  const content = contentDashboardCounts(data.posts || [], todayStr, weekEnd);

  return (
    <div>
      <PageHeader title="Dashboard" description="Business overview" />
      <BackupReminder />
      {nothingLoaded ? errorPanel : <>
      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={retrying} />
      {attentionSection}

      <SummaryRow label="Business summary" focusable className="sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active Projects" value={activeProjects.length} icon={FolderKanban} {...statState("projects")} />
        <StatCard label="Pending Invoices" value={formatCurrency(pendingAmount)} icon={Receipt} tone="warning" hint={`${pendingInvoices.length} invoices`} {...statState("invoices", "income")} />
        <StatCard label="Unbilled hours" value={formatDuration(unbilled)} icon={Clock} tone="primary" hint="Billable, not on an invoice yet" {...statState("timeLogs")} />
        <StatCard label="Working Now" value={workingNow.size} icon={Users} tone="success" hint="Active timers" {...statState("timeLogs")} />
      </SummaryRow>
      <MissingRateNotice notices={pendingNotices} action={{ to: "/invoices?missing_rate=1", label: "Add exchange rates" }} className="mt-3" />
      {toPay && (
        <Link to="/recurring-expenses?tab=this-month" className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border p-4 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="min-w-0">
            <span className="block text-sm font-medium text-muted-foreground">To pay this month</span>
            <span className="block text-2xl font-bold">{formatCurrency(toPay.toPay)}</span>
          </span>
          <span className="min-w-0 text-xs text-muted-foreground">
            {payroll && has("users") ? "Bills and salaries not paid yet" : "Bills not paid yet (salaries could not be checked)"}
            {toPay.missing.length > 0 && ` · ${toPay.missing.length} missing an exchange rate, not added`}
          </span>
        </Link>
      )}

      <section className="mt-6 rounded-xl border p-5" aria-labelledby="content-health-heading">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="content-health-heading" className="font-heading text-lg font-semibold">Content</h2>
          <Link to="/content-calendar" className="text-sm font-medium text-primary hover:underline">Open Content Calendar</Link>
        </div>
        <SummaryRow label="Content summary" focusable className="sm:grid-cols-3">
          <StatCard label="Posts late" value={content.late.length} icon={AlertTriangle} tone={content.late.length ? "danger" : "default"} hint="Creative or approval deadline passed" {...statState("posts")} />
          <StatCard label="Due this week" value={content.dueThisWeek.length} icon={CalendarDays} hint={`Publishing by ${formatDate(weekEnd)}`} {...statState("posts")} />
          <StatCard label="Internal review or client approval" value={content.awaitingApproval.length} icon={Hourglass} tone={content.awaitingApproval.length ? "warning" : "default"} hint="Posts waiting for a decision" {...statState("posts")} />
        </SummaryRow>
        {content.late.length > 0 && (
          <ul className="mt-4 space-y-2" aria-label="Late posts">
            {content.late.slice(0, 6).map((post) => (
              <li key={post.id}>
                <Link to={`/content-calendar?post=${encodeURIComponent(post.id)}`} className="flex items-center justify-between gap-3 rounded-lg bg-rose-50 p-3 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/60">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{post.title || "Untitled post"}</span>
                    <span className="block truncate text-xs text-muted-foreground capitalize">
                      {[lookups.clientMap[post.client_id]?.company_name, stageLabel(postStage(post)), lateReason(post, todayStr) === "creative" ? `Creative due ${formatDate(post.creative_deadline)}` : `Approval due ${formatDate(post.approval_deadline)}`].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <LateBadge reason={lateReason(post, todayStr)} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
        <Panel title="Overdue Tasks" loading={loadingFirst} failed={!has("tasks")} empty={overdueTasks.length === 0} emptyText="No overdue tasks">
          <div className="space-y-2">
            {overdueTasks.slice(0, 6).map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3 rounded-lg bg-rose-50 p-3 dark:bg-rose-950/40">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {lookups.userMap[t.assigned_to]?.full_name || "Unassigned"} · Due {formatDate(t.deadline)}
                  </p>
                </div>
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" aria-label="Overdue" />
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Pending Invoices" loading={loadingFirst} failed={!has("invoices")} empty={pendingInvoices.length === 0} emptyText="No pending invoices">
          <div className="space-y-2">
            {pendingInvoices.slice(0, 6).map((inv) => (
              <div key={inv.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{displayNumber(inv)}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {lookups.clientMap[inv.client_id]?.company_name || "Client"} · Due {formatDate(inv.due_date)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-semibold">{formatCurrency(invoicePaymentState(inv, data.income).balance, recordCurrency(inv))}</span>
                  <StatusBadge status={invoicePaymentState(inv, data.income).status} label={invoicePaymentState(inv, data.income).status === "part_paid" ? "Part paid" : undefined} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <Panel title="Active Projects" className="mt-6" loading={loadingFirst} failed={!has("projects")} empty={activeProjects.length === 0} emptyText="No active projects">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {activeProjects.map((p) => {
            const projTasks = data.tasks.filter((t) => t.project_id === p.id);
            const done = projTasks.filter((t) => t.status === "done").length;
            const pct = projTasks.length ? Math.round((done / projTasks.length) * 100) : 0;
            return (
              <div key={p.id} className="rounded-lg border p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate font-medium">{p.name}</p>
                  <StatusBadge status={p.status} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{lookups.clientMap[p.client_id]?.company_name || "—"}</p>
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{done}/{projTasks.length} tasks</span>
                    <span>{pct}%</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={`${p.name} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Panel>
      </>}
    </div>
  );
}
