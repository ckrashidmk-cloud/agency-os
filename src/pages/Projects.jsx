import { db } from "@/lib/dataClient";
import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";


import { useLookups } from "@/hooks/useLookups";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import ProjectDialog from "@/components/projects/ProjectDialog";
import CustomerRequestsPanel from "@/components/projects/CustomerRequestsPanel";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Plus, FolderKanban } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/format";
import { baseAmountOf, isForeignCurrency, missingRateNotices, recordCurrency, sumInBase } from "@/lib/money";
import { calculateHourlyRate } from "@/lib/staffRates";



export default function Projects() {
  const [searchParams, setSearchParams] = useSearchParams();
  const lookups = useLookups();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [projects, setProjects] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [logs, setLogs] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailures, setLoadFailures] = useState([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        projects: { label: "Projects", load: () => db.entities.Project.list("-created_date") },
        tasks: { label: "Tasks", load: () => db.entities.Task.list() },
        logs: { label: "Time logs", load: () => db.entities.TimeLog.list("-created_date") },
        // Expenses are admin-only; staff cards don't show costs.
        ...(isAdmin ? { expenses: { label: "Expenses", load: () => db.entities.Expense.list() } } : {}),
      });
      if ("projects" in values) setProjects(values.projects || []);
      if ("tasks" in values) setTasks(values.tasks || []);
      if ("logs" in values) setLogs(values.logs || []);
      if ("expenses" in values) setExpenses(values.expenses || []);
      setLoadFailures(failed);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (p) => { setEditing(p); setDialogOpen(true); };

  const handleSave = async (formData) => {
    if (editing?.id) {
      await db.entities.Project.update(editing.id, formData, { base: editing });
    } else {
      await db.entities.Project.create(formData);
    }
    await load();
  };

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Track project budgets, timelines, and progress"
        // Only admins can create projects (migration 20270105000000).
        action={isAdmin ? <Button onClick={openNew}><Plus className="mr-2 h-4 w-4" /> New Project</Button> : null}
      />

      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={loading} />

      <CustomerRequestsPanel clients={lookups.clients} users={lookups.users} onProjectCreated={load} canCreateProject={isAdmin} focusId={searchParams.get("request") || ""} onFocused={() => setSearchParams((current) => { const next = new URLSearchParams(current); next.delete("request"); return next; }, { replace: true })} />

      {loading ? (
        <div className="py-20 text-center text-sm text-muted-foreground">Loading…</div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => {
            const projTasks = tasks.filter((t) => t.project_id === p.id);
            const done = projTasks.filter((t) => t.status === "done").length;
            const pct = projTasks.length ? Math.round((done / projTasks.length) * 100) : 0;
            const taskIds = new Set(projTasks.map((t) => t.id));
            const laborCost = logs
              .filter((l) => taskIds.has(l.task_id))
              .reduce((sum, l) => sum + ((l.duration_minutes || 0) / 60) * calculateHourlyRate(lookups.userMap[l.user_id]), 0);
            // In the workspace currency: an expense in another currency counts by its
            // converted amount, and one without an exchange rate is left out and named below.
            const projectExpenses = sumInBase(expenses.filter((e) => e.project_id === p.id), "amount");
            const expenseCost = projectExpenses.total;
            const expenseNotices = missingRateNotices(projectExpenses.missing, { one: "expense", many: "expenses" });
            const totalCost = laborCost + expenseCost;
            // Costs are in the workspace currency, so profit uses the budget's base amount.
            // A budget in another currency without a rate has no profit yet.
            const baseBudget = baseAmountOf(p, "budget");
            const profit = baseBudget == null ? null : baseBudget - totalCost;
            const isProfit = profit >= 0;
            return (
              <div key={p.id} className="cursor-pointer rounded-xl border p-5 hover:shadow-md" onClick={() => openEdit(p)}>
                <div className="flex items-start justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                    <FolderKanban className="h-5 w-5 text-primary" />
                  </div>
                  <StatusBadge status={p.status} />
                </div>
                <h3 className="mt-3 font-heading font-semibold">{p.name}</h3>
                <p className="text-sm text-muted-foreground">{lookups.clientMap[p.client_id]?.company_name || "—"}</p>
                {p.description && <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{p.description}</p>}
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{done}/{projTasks.length} tasks</span>
                    <span>{pct}%</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                  <span>Budget: <span className="font-medium text-foreground">{formatCurrency(p.budget, recordCurrency(p))}</span>{isAdmin && isForeignCurrency(p) && baseBudget != null && <span className="block">≈ {formatCurrency(baseBudget)}</span>}</span>
                  <span>Due {formatDate(p.end_date)}</span>
                </div>
                {isAdmin && <div className="mt-2 space-y-1 border-t pt-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Labor Cost</span>
                    <span className="font-medium">{formatCurrency(laborCost)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Expenses</span>
                    <span className="font-medium">{formatCurrency(expenseCost)}</span>
                  </div>
                  {expenseNotices.map((notice) => (
                    <p key={notice.currency} className="rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-800 dark:text-amber-300">{notice.text}.</p>
                  ))}
                  {profit == null ? (
                    <p className="rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-800 dark:text-amber-300">
                      Budget in {recordCurrency(p)}: profit is not shown.{" "}
                      <button type="button" className="font-medium underline" onClick={(event) => { event.stopPropagation(); openEdit(p); }}>Add an exchange rate</button>
                    </p>
                  ) : (
                  <div className={`flex items-center justify-between rounded-md px-2 py-1 text-xs font-semibold ${isProfit ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-rose-500/10 text-rose-700 dark:text-rose-400"}`}>
                    <span>{isProfit ? "Net Profit" : "Loss"}</span>
                    <span>{formatCurrency(Math.abs(profit))}</span>
                  </div>
                  )}
                </div>}
              </div>
            );
          })}
          {projects.length === 0 && (
            <p className="py-12 text-center text-sm text-muted-foreground col-span-full">No projects yet</p>
          )}
        </div>
      )}

      <ProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} project={editing} clients={lookups.clients} onSave={handleSave} />
    </div>
  );
}