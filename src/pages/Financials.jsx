import { db } from "@/lib/dataClient";
import { confirmAction } from "@/components/ConfirmDialog";
import React, { useEffect, useState } from "react";


import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import ExpenseDialog from "@/components/expenses/ExpenseDialog";
import IncomeDialog from "@/components/income/IncomeDialog";
import { useToast } from "@/components/ui/use-toast";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import {
  TrendingUp, TrendingDown, IndianRupee, Plus, Paperclip, Check, X, Pencil, Trash2, Receipt, Repeat,
} from "lucide-react";
import RowActions from "@/components/RowActions";
import { formatCurrency, formatCurrencyThousands, formatDate, addMonthsISO, monthISO } from "@/lib/format";
import {
  DEFAULT_EXPENSE_CATEGORIES,
  formatExpenseCategory,
  loadCustomExpenseCategories,
} from "@/lib/expenseCategories";
import { incomeSourceLabel } from "@/lib/income";
import { monthOf } from "@/lib/monthlyTotals";

/** Rows shown in each table. Totals and the chart always use every record. */
export const TABLE_LIMIT = 200;
import { incomeItems, missingRateNotices, recordCurrency, sumInBase } from "@/lib/money";
import MissingRateNotice from "@/components/MissingRateNotice";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { Skeleton } from "@/components/ui/skeleton";
import { isRealInvoice } from "@/lib/invoices";
import { isFileRef, legacyPath, openStoredFile } from "@/lib/fileStorage";



export default function Financials() {
  const { user } = useAuth();
  const lookups = useLookups();
  const { toast } = useToast();
  const [expenses, setExpenses] = useState([]);
  const [customCategories, setCustomCategories] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [incomeEntries, setIncomeEntries] = useState([]);
  const [incomeDialogOpen, setIncomeDialogOpen] = useState(false);
  const [editingIncome, setEditingIncome] = useState(null);
  const [deletingIncomeId, setDeletingIncomeId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailures, setLoadFailures] = useState([]);
  // Lists that have loaded at least once; a total is only shown once all of its lists have.
  const [loadedKeys, setLoadedKeys] = useState([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const isAdmin = user?.role === "admin";

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        // All records: totals and the chart count every one. Only the tables below are limited.
        expenses: { label: "Expenses", load: () => db.entities.Expense.list("-date_incurred") },
        invoices: { label: "Invoices", load: () => db.entities.Invoice.list("-created_date") },
        income: { label: "Income", load: () => db.entities.Income.list("-date_received") },
      });
      if ("expenses" in values) setExpenses(values.expenses || []);
      if ("invoices" in values) setInvoices(values.invoices || []);
      if ("income" in values) setIncomeEntries(values.income || []);
      setLoadedKeys((current) => [...new Set([...current, ...Object.keys(values)])]);
      setLoadFailures(failed);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    setCustomCategories(loadCustomExpenseCategories());
  }, []);

  const categories = [
    ...DEFAULT_EXPENSE_CATEGORIES,
    ...customCategories
      .filter((value) => !DEFAULT_EXPENSE_CATEGORIES.some((category) => category.value === value))
      .map((value) => ({ value, label: formatExpenseCategory(value) })),
    ...expenses
      .map((expense) => expense.category)
      .filter((value) => value && !DEFAULT_EXPENSE_CATEGORIES.some((category) => category.value === value) && !customCategories.includes(value))
      .filter((value, index, list) => list.indexOf(value) === index)
      .map((value) => ({ value, label: formatExpenseCategory(value) })),
  ];
  const categoryLabels = Object.fromEntries(categories.map((category) => [category.value, category.label]));

  // Build last 6 months for the P&L chart
  const months = [];
  // Months in the workspace timezone, so a new month starts at midnight there.
  const thisMonth = monthISO();
  for (let i = 5; i >= 0; i--) {
    const key = addMonthsISO(thisMonth, -i);
    months.push({
      key,
      label: new Date(`${key}-15T12:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" }),
      income: 0,
      expenses: 0,
      tax: 0,
      tds: 0,
    });
  }

  // Income in the workspace currency: paid invoices plus logged income, by base amount.
  // An invoice linked from an income entry is counted through that entry only.
  // Records in another currency without a rate are left out and listed below.
  const income = incomeItems(invoices.filter((invoice) => invoice.status === "paid"), incomeEntries, undefined, { invoices });
  // Same month rule as Targets (incomeForMonth), so both pages agree.
  // Income and profit leave tax out: it is collected for the government, not earned.
  income.items.forEach(({ date, net, tax, tds = 0 }) => {
    const m = months.find((month) => month.key === monthOf(date));
    if (m) { m.income += net; m.tax += tax; m.tds += tds; }
  });
  const rateNotices = [
    ...missingRateNotices(income.missingInvoices, { one: "paid invoice", many: "paid invoices" }),
    ...missingRateNotices(income.missingIncome, { one: "income entry", many: "income entries" }),
  ];

  expenses.forEach((exp) => {
    if (exp.date_incurred) {
      const key = exp.date_incurred.slice(0, 7);
      const m = months.find((m) => m.key === key);
      if (m) m.expenses += sumInBase([exp], "amount").total;
    }
  });

  const currentMonth = months[months.length - 1];
  // The chart starts at the first month that has income or expenses (this month at least).
  const firstWithData = months.findIndex((month) => month.income || month.expenses || month.tax);
  const chartMonths = firstWithData === -1 ? [currentMonth] : months.slice(firstWithData);
  const monthIncome = currentMonth.income;
  const monthExpenses = currentMonth.expenses;
  const monthTax = Math.round(currentMonth.tax * 100) / 100;
  // TDS the clients deducted counts as income, but is not cash received.
  const monthTds = Math.round(currentMonth.tds * 100) / 100;
  const netProfit = monthIncome - monthExpenses;

  // Category breakdown (all expenses)
  const categoryTotals = {};
  expenses.forEach((e) => {
    const cat = e.category || "other";
    // In the workspace currency, like the chart; an expense without a rate is left out.
    categoryTotals[cat] = (categoryTotals[cat] || 0) + sumInBase([e], "amount").total;
  });
  const maxCategory = Math.max(...Object.values(categoryTotals), 1);

  const matchingExpenses = categoryFilter === "all"
    ? expenses
    : expenses.filter((e) => e.category === categoryFilter);
  // The tables show the latest entries only; totals above use them all.
  const visibleExpenses = matchingExpenses.slice(0, TABLE_LIMIT);
  const visibleIncome = incomeEntries.slice(0, TABLE_LIMIT);

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (exp) => { setEditing(exp); setDialogOpen(true); };

  const openNewIncome = () => { setEditingIncome(null); setIncomeDialogOpen(true); };
  const openEditIncome = (entry) => { setEditingIncome(entry); setIncomeDialogOpen(true); };
  const clientName = (id) => {
    const client = lookups.clientMap[id];
    return client ? client.company_name || client.name || client.email || "Unnamed client" : "—";
  };

  const saveIncome = async (formData) => {
    if (editingIncome?.id) {
      await db.entities.Income.update(editingIncome.id, formData, { base: editingIncome });
    } else {
      await db.entities.Income.create({ ...formData, logged_by: user?.id });
    }
    await load();
    toast({ title: editingIncome?.id ? "Income updated" : "Income logged", description: `${formatCurrency(formData.amount, recordCurrency(formData))} on ${formatDate(formData.date_received)}.` });
  };

  const deleteIncome = async (entry) => {
    if (deletingIncomeId) return;
    if (!(await confirmAction({
      title: `Delete the income entry of ${formatCurrency(entry.amount, recordCurrency(entry))} on ${formatDate(entry.date_received)}?`,
      description: "It is removed from Financials and the totals. This cannot be undone.",
      confirmLabel: "Delete income",
      destructive: true,
    }))) return;
    setDeletingIncomeId(entry.id);
    try {
      await db.entities.Income.delete(entry.id);
      await load();
      toast({ title: "Income deleted", description: `${formatCurrency(entry.amount, recordCurrency(entry))} on ${formatDate(entry.date_received)} was removed.` });
    } catch (error) {
      console.error("Income delete error:", error);
      toast({ title: "Could not delete income", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setDeletingIncomeId("");
    }
  };

  const updateStatus = async (id, status) => {
    try {
      await db.entities.Expense.update(id, { status });
      load();
    } catch (e) { console.error(e); }
  };

  const viewReceipt = async (uri) => {
    try {
      if (isFileRef(uri)) { await openStoredFile(uri); return; }
      // Older receipts: a path in the old bucket.
      const { signed_url } = await db.integrations.Core.CreateFileSignedUrl({ file_uri: legacyPath(uri) || uri });
      if (!window.open(signed_url, "_blank")) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
    } catch (e) {
      console.error(e);
      toast({ title: "Could not open the receipt", description: e?.message || "Please try again.", variant: "destructive" });
    }
  };

  const firstLoad = loading && loadedKeys.length === 0;
  const has = (...keys) => keys.every((key) => loadedKeys.includes(key));
  const statState = (...keys) => ({ loading: firstLoad, unavailable: !firstLoad && !has(...keys) });
  const nothingLoaded = !loading && loadedKeys.length === 0;

  return (
    <div>
      <PageHeader
        title="Financials"
        description="Track income, expenses, and profitability"
        action={<div className="flex flex-wrap gap-2">
          {isAdmin && <Button variant="outline" onClick={openNewIncome}><Plus className="mr-2 h-4 w-4" /> Log Income</Button>}
          <Button onClick={openNew}><Plus className="mr-2 h-4 w-4" /> Log Expense</Button>
        </div>}
      />

      {nothingLoaded ? <LoadErrorPanel what="financial records" onRetry={load} retrying={loading} /> : <>
      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={loading} />

      <SummaryRow label="Financial summary" focusable className="mb-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={`Income · ${currentMonth.label}`} value={formatCurrency(monthIncome)} icon={IndianRupee} tone="success" hint={monthTds > 0 ? `Without tax · includes ${formatCurrency(monthTds)} TDS deducted` : "Without tax"} {...statState("invoices", "income")} />
        <StatCard label={`Expenses · ${currentMonth.label}`} value={formatCurrency(monthExpenses)} icon={TrendingDown} tone="danger" {...statState("expenses")} />
        <StatCard label="Net Profit" value={formatCurrency(netProfit)} icon={TrendingUp} tone={netProfit >= 0 ? "primary" : "danger"} {...statState("invoices", "income", "expenses")} />
        <StatCard label={`Tax collected · ${currentMonth.label}`} value={formatCurrency(monthTax)} icon={Receipt} hint="GST or VAT, not income" {...statState("invoices", "income")} />
      </SummaryRow>
      {!firstLoad && (
        <MissingRateNotice
          notices={rateNotices}
          action={income.missingInvoices.length
            ? { to: "/invoices?missing_rate=1", label: "Add exchange rates" }
            : { onClick: () => document.getElementById("recent-income")?.scrollIntoView({ behavior: "smooth" }), label: "Show income entries" }}
          className="-mt-2 mb-6"
        />
      )}

      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border bg-card p-5 lg:col-span-2">
          <h3 className="mb-4 font-heading text-sm font-semibold">Income vs Expenses</h3>
          {firstLoad ? <Skeleton className="h-[280px] w-full" role="status" aria-label="Loading chart" />
            : !has("invoices", "income", "expenses") ? <p className="flex h-[120px] items-center justify-center text-sm text-muted-foreground">The chart needs income, invoices and expenses. Use Retry above.</p> : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={chartMonths}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={12} />
              <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} tickFormatter={(v) => formatCurrencyThousands(v)} />
              <Tooltip
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: "0.5rem", color: "hsl(var(--popover-foreground))" }}
                formatter={(v) => formatCurrency(v)}
              />
              <Legend />
              <Bar dataKey="income" name="Income" fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
              <Bar dataKey="expenses" name="Expenses" fill="hsl(var(--chart-4))" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
          )}
        </div>

        <div className="rounded-xl border bg-card p-5">
          <h3 className="mb-4 font-heading text-sm font-semibold">By Category</h3>
          {firstLoad ? <ListSkeleton rows={4} label="Loading categories" className="border-0 p-0" />
            : !has("expenses") ? <p className="text-sm text-muted-foreground">Expenses couldn’t be loaded.</p> : (
          <div className="space-y-3">
            {categories.map((cat) => {
              const total = categoryTotals[cat.value] || 0;
              return (
                <div key={cat.value}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">{cat.label}</span>
                    <span className="font-medium">{formatCurrency(total)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(total / maxCategory) * 100}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          )}
        </div>
      </div>

      <h3 id="recent-income" className="mb-4 font-heading text-sm font-semibold">Recent Income</h3>
      {firstLoad ? (
        <ListSkeleton rows={3} label="Loading income" className="mb-6" />
      ) : !has("income") ? (
        <LoadErrorPanel what="income entries" onRetry={load} retrying={loading} className="mb-6" />
      ) : (
        <div className="mb-6 overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Date</th>
                <th className="px-4 py-3 text-left font-medium">Source</th>
                <th className="px-4 py-3 text-left font-medium">Client</th>
                <th className="px-4 py-3 text-left font-medium">Amount</th>
                <th className="px-4 py-3 text-left font-medium">Note</th>
                <th className="px-4 py-3 text-left font-medium">Logged by</th>
                {isAdmin && <th className="px-4 py-3 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visibleIncome.map((entry) => {
                const linkedInvoice = entry.invoice_id && invoices.find((invoice) => invoice.id === entry.invoice_id);
                return (
                  <tr key={entry.id} className="border-t hover:bg-muted/30">
                    <td className="px-4 py-3 text-muted-foreground">{formatDate(entry.date_received)}</td>
                    <td className="px-4 py-3 font-medium">{incomeSourceLabel(entry.source)}{linkedInvoice && <span className="block text-xs font-normal text-muted-foreground">{linkedInvoice.invoice_number || "Linked invoice"}</span>}</td>
                    <td className="px-4 py-3 text-muted-foreground">{entry.client_id ? clientName(entry.client_id) : "—"}</td>
                    <td className="px-4 py-3 font-semibold">
                      {formatCurrency(entry.amount, recordCurrency(entry))}
                      {income.missingIncome.includes(entry) && <span className="block text-xs font-normal text-amber-700 dark:text-amber-400">No exchange rate</span>}
                    </td>
                    <td className="max-w-xs truncate px-4 py-3 text-muted-foreground" title={entry.note || ""}>{entry.note || "—"}</td>
                    <td className="px-4 py-3 text-muted-foreground">{lookups.userMap[entry.logged_by]?.full_name || lookups.userMap[entry.logged_by]?.email || "—"}</td>
                    {isAdmin && (
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => openEditIncome(entry)} title="Edit income" aria-label="Edit income"><Pencil className="h-4 w-4" /></Button>
                          <Button size="sm" variant="ghost" onClick={() => deleteIncome(entry)} disabled={deletingIncomeId === entry.id} title="Delete income" aria-label="Delete income"><Trash2 className="h-4 w-4 text-rose-500" /></Button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
              {incomeEntries.length === 0 && (
                <tr><td colSpan={isAdmin ? 7 : 6} className="px-4 py-8 text-center text-muted-foreground">No income logged yet. Paid invoices are still counted in the totals.</td></tr>
              )}
            </tbody>
          </table>
          {incomeEntries.length > visibleIncome.length && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the latest {visibleIncome.length} of {incomeEntries.length} income entries. Totals and the chart include all of them.</p>}
        </div>
      )}

      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-heading text-sm font-semibold">Recent Expenses</h3>
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {categories.map((category) => <SelectItem key={category.value} value={category.value}>{category.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {firstLoad ? (
        <ListSkeleton rows={5} label="Loading expenses" />
      ) : !has("expenses") ? (
        <LoadErrorPanel what="expenses" onRetry={load} retrying={loading} />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Category</th>
                <th className="px-4 py-3 text-left font-medium">Description</th>
                <th className="px-4 py-3 text-left font-medium">Amount</th>
                <th className="px-4 py-3 text-left font-medium">Date</th>
                <th className="px-4 py-3 text-left font-medium">Logged by</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-left font-medium">Receipt</th>
                {isAdmin && <th className="px-4 py-3 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visibleExpenses.map((exp) => (
                <tr key={exp.id} className="border-t hover:bg-muted/30">
                  <td className="cursor-pointer px-4 py-3 font-medium hover:text-primary" onClick={() => isAdmin && openEdit(exp)}>
                    {categoryLabels[exp.category] || formatExpenseCategory(exp.category)}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{exp.description || "—"}</td>
                  <td className="px-4 py-3 font-semibold">{formatCurrency(exp.amount)}</td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDate(exp.date_incurred)}</td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {lookups.userMap[exp.logged_by]?.full_name || lookups.userMap[exp.logged_by]?.email || "—"}
                  </td>
                  <td className="px-4 py-3"><StatusBadge status={exp.status} /></td>
                  <td className="px-4 py-3">
                    {exp.receipt_file_uri ? (
                      <Button size="sm" variant="ghost" onClick={() => viewReceipt(exp.receipt_file_uri)}>
                        <Paperclip className="h-4 w-4" />
                      </Button>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {exp.status === "pending" && (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => updateStatus(exp.id, "approved")} title="Approve">
                              <Check className="h-4 w-4 text-emerald-500" />
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => updateStatus(exp.id, "rejected")} title="Reject">
                              <X className="h-4 w-4 text-rose-500" />
                            </Button>
                          </>
                        )}
                        {exp.status === "approved" && (
                          <Button size="sm" variant="outline" onClick={() => updateStatus(exp.id, "reimbursed")}>
                            <Check className="mr-1 h-3 w-3" /> Reimburse
                          </Button>
                        )}
                        {/* Salaries come from Payroll, and a bill already paid from Recurring expenses has its item. */}
                        <RowActions
                          name={exp.description || categoryLabels[exp.category] || "Expense"}
                          items={[
                            exp.category !== "payroll" && !exp.payslip_id && !exp.advance_id && !exp.statutory_type && !exp.recurring_expense_id
                              && { label: "Make recurring", icon: Repeat, to: `/recurring-expenses?from_expense=${encodeURIComponent(exp.id)}` },
                            exp.recurring_expense_id && { label: "Open in Recurring expenses", icon: Repeat, to: "/recurring-expenses?tab=all" },
                          ]}
                        />
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {visibleExpenses.length === 0 && (
                <tr><td colSpan={isAdmin ? 8 : 7} className="px-4 py-8 text-center text-muted-foreground">No expenses found</td></tr>
              )}
            </tbody>
          </table>
          {matchingExpenses.length > visibleExpenses.length && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the latest {visibleExpenses.length} of {matchingExpenses.length} expenses. Totals and the chart include all of them.</p>}
        </div>
      )}
      </>}

      {isAdmin && (
        <IncomeDialog
          open={incomeDialogOpen}
          onOpenChange={setIncomeDialogOpen}
          income={editingIncome}
          clients={lookups.clients}
          invoices={invoices.filter(isRealInvoice)}
          onSave={saveIncome}
        />
      )}

      <ExpenseDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        expense={editing}
        projects={lookups.projects}
        onSave={async (formData) => {
          const expenseData = { ...formData, logged_by: user?.id };
          if (editing?.id) {
            await db.entities.Expense.update(editing.id, expenseData, { base: editing });
          } else {
            await db.entities.Expense.create(expenseData);
          }
          await load();
        }}
        onCategoryAdded={setCustomCategories}
      />
    </div>
  );
}