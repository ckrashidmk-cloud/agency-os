import { db } from "@/lib/dataClient";
import React, { useCallback, useEffect, useState } from "react";


import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import StatCard from "@/components/StatCard";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { formatCurrency, formatDuration, formatDate } from "@/lib/format";
import {
  FolderKanban, Receipt, Clock, Users, AlertTriangle, CheckCircle2, CalendarDays, Hourglass,
} from "lucide-react";
import { Link } from "react-router-dom";
import { endOfWeek, format } from "date-fns";
import LateBadge from "@/components/content/LateBadge";
import { contentDashboardCounts, lateReason, postStage, stageLabel } from "@/lib/postRules";



export default function Dashboard() {
  const { user } = useAuth();
  const lookups = useLookups();
  const isAdmin = user?.role === "admin";
  const [data, setData] = useState({
    projects: [], tasks: [], invoices: [], timeLogs: [], users: [], posts: [], loaded: false, loadedKeys: [],
  });

  const [loadFailures, setLoadFailures] = useState([]);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    setRetrying(true);
    try {
      const { values, failed } = await loadSettled({
        projects: { label: "Projects", load: () => db.entities.Project.list() },
        tasks: { label: "Tasks", load: () => db.entities.Task.list("-created_date", 100) },
        timeLogs: { label: "Time logs", load: () => db.entities.TimeLog.list("-created_date", 200) },
        // Invoices and the full team list are admin-only; the staff dashboard doesn't use them.
        ...(isAdmin ? {
          invoices: { label: "Invoices", load: () => db.entities.Invoice.list() },
          users: { label: "Team members", load: () => db.entities.User.list() },
          posts: { label: "Content posts", load: () => db.entities.SocialPost.list() },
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

  // Until a list has loaded, its numbers are unknown: show a placeholder, not 0.
  const loadingFirst = !data.loaded;
  const has = (key) => data.loadedKeys.includes(key);
  const statState = (...keys) => ({ loading: loadingFirst, unavailable: !loadingFirst && !keys.every(has) });
  const nothingLoaded = data.loaded && data.loadedKeys.length === 0;
  const errorPanel = <LoadErrorPanel what="the dashboard" onRetry={load} retrying={retrying} className="mt-4" />;

  const activeProjects = data.projects.filter((p) => p.status === "active");
  const pendingInvoices = data.invoices.filter((i) => i.status === "sent" || i.status === "overdue");
  const unbilled = data.timeLogs
    .filter((l) => l.is_billable)
    .reduce((sum, l) => sum + (l.duration_minutes || 0), 0);
  const pendingAmount = pendingInvoices.reduce((s, i) => s + (i.total_amount || 0), 0);
  const overdueTasks = data.tasks.filter(
    (t) => t.deadline && new Date(t.deadline) < new Date(new Date().toDateString()) && t.status !== "done"
  );

  // Staff currently working = time logs with start but no end today
  const workingNow = new Set(
    data.timeLogs.filter((l) => l.start_time && !l.end_time).map((l) => l.user_id)
  );

  if (!isAdmin) {
    // Staff dashboard: show their own stats
    const myTasks = data.tasks.filter((t) => t.assigned_to === user?.id);
    const myTime = data.timeLogs.filter((l) => l.user_id === user?.id);
    const myHours = myTime.reduce((s, l) => s + (l.duration_minutes || 0), 0);
    return (
      <div>
        <PageHeader title="Dashboard" description="Your work at a glance" />
        {nothingLoaded ? errorPanel : <>
        <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={retrying} />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label="My Tasks" value={myTasks.length} icon={FolderKanban} {...statState("tasks")} />
          <StatCard label="In Progress" value={myTasks.filter((t) => t.status === "in_progress").length} icon={Clock} tone="primary" {...statState("tasks")} />
          <StatCard label="Completed" value={myTasks.filter((t) => t.status === "done").length} icon={CheckCircle2} tone="success" {...statState("tasks")} />
          <StatCard label="Hours Logged" value={formatDuration(myHours)} icon={Clock} {...statState("timeLogs")} />
        </div>
        <h2 className="mb-3 mt-8 font-heading text-lg font-semibold">My Active Tasks</h2>
        {loadingFirst ? <ListSkeleton rows={4} label="Loading tasks" /> : !has("tasks") ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">Tasks couldn’t be loaded. Use Retry above.</p> : (
        <div className="space-y-2">
          {myTasks.filter((t) => t.status !== "done").slice(0, 10).map((t) => (
            <div key={t.id} className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">{t.title}</p>
                <p className="text-xs text-muted-foreground">{lookups.projectMap[t.project_id]?.name || "No project"}</p>
              </div>
              <div className="flex items-center gap-2">
                <PriorityBadge priority={t.priority} />
                <StatusBadge status={t.status} />
              </div>
            </div>
          ))}
          {myTasks.filter((t) => t.status !== "done").length === 0 && (
            <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground">No active tasks</p>
          )}
        </div>
        )}
        </>}
      </div>
    );
  }

  const todayStr = format(new Date(), "yyyy-MM-dd");
  const weekEnd = format(endOfWeek(new Date(), { weekStartsOn: 1 }), "yyyy-MM-dd");
  const content = contentDashboardCounts(data.posts || [], todayStr, weekEnd);

  return (
    <div>
      <PageHeader title="Dashboard" description="Business overview" />
      {nothingLoaded ? errorPanel : <>
      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={retrying} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Active Projects" value={activeProjects.length} icon={FolderKanban} {...statState("projects")} />
        <StatCard label="Pending Invoices" value={formatCurrency(pendingAmount)} icon={Receipt} tone="warning" hint={`${pendingInvoices.length} invoices`} {...statState("invoices")} />
        <StatCard label="Unbilled Hours" value={formatDuration(unbilled)} icon={Clock} tone="primary" hint="Billable, not invoiced" {...statState("timeLogs")} />
        <StatCard label="Working Now" value={workingNow.size} icon={Users} tone="success" hint="Active timers" {...statState("timeLogs")} />
      </div>

      <section className="mt-6 rounded-xl border p-5" aria-labelledby="content-health-heading">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="content-health-heading" className="font-heading text-lg font-semibold">Content</h2>
          <Link to="/content-calendar" className="text-sm font-medium text-primary hover:underline">Open Content Calendar</Link>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard label="Posts late" value={content.late.length} icon={AlertTriangle} tone={content.late.length ? "danger" : "default"} hint="Creative or approval deadline passed" {...statState("posts")} />
          <StatCard label="Due this week" value={content.dueThisWeek.length} icon={CalendarDays} hint={`Publishing by ${formatDate(weekEnd)}`} {...statState("posts")} />
          <StatCard label="Waiting for approval" value={content.awaitingApproval.length} icon={Hourglass} tone={content.awaitingApproval.length ? "warning" : "default"} hint="Internal review or client approval" {...statState("posts")} />
        </div>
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

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border p-5">
          <h2 className="mb-4 font-heading text-lg font-semibold">Overdue Tasks</h2>
          <div className="space-y-2">
            {overdueTasks.slice(0, 6).map((t) => (
              <div key={t.id} className="flex items-center justify-between rounded-lg bg-rose-50 p-3 dark:bg-rose-950/40">
                <div>
                  <p className="text-sm font-medium">{t.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {lookups.userMap[t.assigned_to]?.full_name || "Unassigned"} · Due {formatDate(t.deadline)}
                  </p>
                </div>
                <AlertTriangle className="h-4 w-4 text-rose-500" />
              </div>
            ))}
            {loadingFirst && <ListSkeleton rows={3} label="Loading overdue tasks" className="border-0 p-0" />}
            {!loadingFirst && !has("tasks") && <p className="py-2 text-sm text-muted-foreground">Tasks couldn’t be loaded.</p>}
            {has("tasks") && overdueTasks.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No overdue tasks 🎉</p>
            )}
          </div>
        </div>

        <div className="rounded-xl border p-5">
          <h2 className="mb-4 font-heading text-lg font-semibold">Pending Invoices</h2>
          <div className="space-y-2">
            {pendingInvoices.slice(0, 6).map((inv) => (
              <div key={inv.id} className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <p className="text-sm font-medium">{inv.invoice_number}</p>
                  <p className="text-xs text-muted-foreground">
                    {lookups.clientMap[inv.client_id]?.company_name || "Client"} · Due {formatDate(inv.due_date)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{formatCurrency(inv.total_amount)}</span>
                  <StatusBadge status={inv.status} />
                </div>
              </div>
            ))}
            {loadingFirst && <ListSkeleton rows={3} label="Loading invoices" className="border-0 p-0" />}
            {!loadingFirst && !has("invoices") && <p className="py-2 text-sm text-muted-foreground">Invoices couldn’t be loaded.</p>}
            {has("invoices") && pendingInvoices.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No pending invoices</p>
            )}
          </div>
        </div>
      </div>

      <div className="mt-6 rounded-xl border p-5">
        <h2 className="mb-4 font-heading text-lg font-semibold">Active Projects</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {activeProjects.map((p) => {
            const projTasks = data.tasks.filter((t) => t.project_id === p.id);
            const done = projTasks.filter((t) => t.status === "done").length;
            const pct = projTasks.length ? Math.round((done / projTasks.length) * 100) : 0;
            return (
              <div key={p.id} className="rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <p className="font-medium">{p.name}</p>
                  <StatusBadge status={p.status} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{lookups.clientMap[p.client_id]?.company_name || "—"}</p>
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{done}/{projTasks.length} tasks</span>
                    <span>{pct}%</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              </div>
            );
          })}
          {loadingFirst && <ListSkeleton rows={2} label="Loading projects" className="col-span-full border-0 p-0" />}
          {!loadingFirst && !has("projects") && <p className="col-span-full py-2 text-sm text-muted-foreground">Projects couldn’t be loaded.</p>}
          {has("projects") && activeProjects.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground col-span-full">No active projects</p>
          )}
        </div>
      </div>
      </>}
    </div>
  );
}