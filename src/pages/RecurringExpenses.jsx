import React, { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import StatCard from "@/components/StatCard";
import MissingRateNotice from "@/components/MissingRateNotice";
import RowActions from "@/components/RowActions";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { confirmAction } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import { CheckCircle2, ChevronDown, ChevronUp, Pause, Pencil, Play, Plus, Search, SkipForward, Square, Undo2, Wallet } from "lucide-react";
import { loadSettled } from "@/lib/loadSettled";
import { addDaysISO, formatCurrency, formatDate, todayISO } from "@/lib/format";
import { missingRateNotices } from "@/lib/money";
import { formatExpenseCategory } from "@/lib/expenseCategories";
import { monthLabel, payrollPeople } from "@/lib/payroll";
import {
  AlreadyPaidError, GROUPS, RECURRING_EXPENSE_MIGRATION, STATUS_LABELS, billEntries, comingMonths, expenseIdFor, itemFromExpense, itemRecord,
  markPaid, methodLabel, overdueBills, pausePatch, repeatLabel, resumePatch, salariesNotSetUp, skipPatch, stopPatch, thisMonth,
  undoPaid, unskipPatch,
} from "@/lib/recurringExpenses";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import RecurringExpenseDialog from "@/components/recurringExpenses/RecurringExpenseDialog";
import MarkPaidDialog from "@/components/recurringExpenses/MarkPaidDialog";

const TABS = ["this-month", "coming", "all"];
const STATE_LABELS = { overdue: "Overdue", due_soon: "Due soon", upcoming: "Due", paid: "Paid", skipped: "Skipped" };
const STATE_CLASSES = {
  overdue: "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100",
  due_soon: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
  upcoming: "",
  paid: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100",
  skipped: "text-muted-foreground",
};
const rateNotices = (missing) => missingRateNotices(missing, { one: "item", many: "items" });
const money = (entry) => `${entry.estimate ? "about " : ""}${formatCurrency(entry.amount, entry.currency)}`;

function StateBadge({ state }) {
  return <Badge variant="outline" className={STATE_CLASSES[state]}>{STATE_LABELS[state]}</Badge>;
}

/** One due date of a bill, with what you can do about it. */
function BillRow({ entry, busy, onMarkPaid, onConfirm, onSkip, onUnskip, onUndoPaid }) {
  const { item, period, state } = entry;
  const unpaid = state === "overdue" || state === "due_soon" || state === "upcoming";
  const quick = unpaid && item.auto_paid && item.amount_type === "fixed";
  const name = `${item.name} ${formatDate(period)}`;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-48">
        <p className="break-words text-sm font-medium">{item.name}</p>
        <p className="break-words text-xs text-muted-foreground">
          Due {formatDate(period)}{item.paid_to ? ` · ${item.paid_to}` : ""}{item.auto_paid ? " · Paid automatically" : ""}
          {entry.expense ? ` · Paid ${formatDate(entry.expense.date_incurred)}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-sm font-semibold">{money(entry)}</span>
        {entry.base == null && <span className="text-xs text-amber-700 dark:text-amber-400">No exchange rate</span>}
        <StateBadge state={state} />
      </div>
      <RowActions
        name={name}
        className="ml-auto"
        main={quick
          ? { label: busy ? "Saving…" : "Confirm paid", icon: CheckCircle2, onClick: () => onConfirm(entry), disabled: busy }
          : unpaid ? { label: "Mark paid", onClick: () => onMarkPaid(entry), disabled: busy }
            : state === "skipped" ? { label: "Undo skip", icon: Undo2, onClick: () => onUnskip(entry), disabled: busy } : null}
        items={[
          quick && { label: "Mark paid with other details", onSelect: () => onMarkPaid(entry) },
          unpaid && { label: "Skip this time", icon: SkipForward, onSelect: () => onSkip(entry) },
          state === "paid" && { label: "Undo paid", icon: Undo2, onSelect: () => onUndoPaid(entry), destructive: true },
        ]}
      />
    </li>
  );
}

function SalaryRows({ entries }) {
  return entries.map((entry) => (
    <li key={entry.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-40">
        <p className="break-words text-sm font-medium">{entry.name}</p>
        <p className="text-xs text-muted-foreground">{entry.source === "payslip" ? "From the payslip" : "Monthly salary (no payslip yet)"}</p>
      </div>
      <div className="shrink-0 text-right text-sm">
        <p className="font-semibold">{formatCurrency(entry.amount, entry.currency)}</p>
        {entry.source === "payslip" && <p className="text-xs text-muted-foreground">Paid {formatCurrency(entry.paid, entry.currency)} · To pay {formatCurrency(entry.toPay, entry.currency)}</p>}
        {entry.base == null && <p className="text-xs text-amber-700 dark:text-amber-400">No exchange rate</p>}
      </div>
    </li>
  ));
}

function SalariesBlock({ month, entries, payroll, notSetUp }) {
  return (
    <section aria-label="Salaries" className="rounded-xl border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <h3 className="text-sm font-semibold">Salaries</h3>
        <Link to={`/payroll?month=${month}`} className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-2 hover:underline md:min-h-9">Open Payroll</Link>
      </div>
      {!payroll ? (
        <p className="px-3 py-3 text-sm text-muted-foreground">Salaries could not be loaded. Use Retry above.</p>
      ) : notSetUp && !entries.length ? (
        <p className="px-3 py-3 text-sm text-muted-foreground">Salaries are not set up yet. Add each person's monthly salary in <Link to="/payroll" className="font-medium text-primary underline">Payroll</Link>.</p>
      ) : entries.length ? (
        <ul><SalaryRows entries={entries} /></ul>
      ) : (
        <p className="px-3 py-3 text-sm text-muted-foreground">No salaries this month.</p>
      )}
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">Salaries are paid and changed in Payroll only.</p>
    </section>
  );
}

export default function RecurringExpenses() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get("tab")) ? params.get("tab") : "this-month";
  const setTab = (value) => setParams((current) => { const next = new URLSearchParams(current); next.set("tab", value); return next; }, { replace: true });
  const { state, recheck } = useMigrationReady(user, RECURRING_EXPENSE_MIGRATION);
  const [data, setData] = useState({ items: [], expenses: [], users: [], people: [], payslips: [] });
  const [loadedKeys, setLoadedKeys] = useState([]);
  const [failures, setFailures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [editing, setEditing] = useState({ open: false, item: null, initial: null });
  const [paying, setPaying] = useState({ open: false, entry: null });
  const [months, setMonths] = useState("3");
  const [openMonth, setOpenMonth] = useState("");
  const [search, setSearch] = useState("");
  const today = todayISO();

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        items: { label: "Recurring expenses", load: () => db.entities.RecurringExpense.list("-created_date", 1000) },
        expenses: { label: "Expenses", load: () => db.entities.Expense.list("-date_incurred", 2000) },
        users: { label: "Team members", load: () => db.entities.User.list() },
        people: { label: "Payroll people", load: () => db.entities.PayrollPerson.list() },
        payslips: { label: "Payslips", load: () => db.entities.Payslip.list("-month", 2000) },
      });
      setData((current) => ({ ...current, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value || []])) }));
      setLoadedKeys((current) => [...new Set([...current, ...Object.keys(values)])]);
      setFailures(failed);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (state === "ready") load(); }, [state]);

  // "Make recurring" in Financials opens this page with ?from_expense=<id>: start from its details.
  const fromExpense = params.get("from_expense");
  useEffect(() => {
    if (!fromExpense || !loadedKeys.includes("expenses")) return;
    const expense = data.expenses.find((row) => row.id === fromExpense);
    setParams((current) => { const next = new URLSearchParams(current); next.delete("from_expense"); next.set("tab", "all"); return next; }, { replace: true });
    if (expense) setEditing({ open: true, item: null, initial: itemFromExpense(expense, today) });
    else toast({ title: "That expense could not be found", description: "Add the recurring expense here instead.", variant: "destructive" });
  }, [fromExpense, loadedKeys]);

  // Note: the item and expense lists must both load before anything is shown as due or paid.
  const has = (...keys) => keys.every((key) => loadedKeys.includes(key));
  const payrollLoaded = has("users", "people", "payslips");
  const people = useMemo(() => payrollPeople(data.users, data.people), [data.users, data.people]);
  const payroll = payrollLoaded ? { people, payslips: data.payslips } : { people: [], payslips: [] };
  const month = useMemo(() => thisMonth({ items: data.items, expenses: data.expenses, ...payroll, today }), [data, payrollLoaded, today]);
  const coming = useMemo(() => comingMonths({ items: data.items, expenses: data.expenses, ...payroll, count: Number(months), today }), [data, payrollLoaded, months, today]);
  const notSetUp = payrollLoaded && salariesNotSetUp(people);

  const change = async (key, work, done) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await work();
      if (done) toast(done);
      await load();
    } catch (error) {
      if (error instanceof AlreadyPaidError) {
        toast({ title: "Already paid for this date", description: "It was recorded a moment ago, maybe in another tab. Nothing new was added.", variant: "destructive" });
        await load();
      } else {
        toast({ title: "Could not save the change", description: error?.message || "Please try again.", variant: "destructive" });
      }
    } finally {
      setBusyKey("");
    }
  };

  const update = (item, patch) => db.entities.RecurringExpense.update(item.id, patch);

  const confirmPaid = (entry) => change(entry.key, async () => {
    const expense = await markPaid(entry.item, entry.period, { date: today, amount: entry.item.amount, currency: entry.item.currency, rate: entry.item.exchange_rate, method: entry.item.payment_method, userId: user?.id });
    toast({
      title: "Marked paid",
      description: `${entry.item.name}: ${formatCurrency(expense.amount, expense.currency)} today. It is now in Expenses.`,
      action: <ToastAction altText={`Undo paid for ${entry.item.name}`} onClick={() => change(entry.key, () => undoPaid(entry.item, entry.period, expense), { title: "Payment undone" })}>Undo</ToastAction>,
    });
  });

  const skip = (entry) => change(entry.key, async () => {
    await update(entry.item, skipPatch(entry.item, entry.period, today));
    toast({
      title: `Skipped ${formatDate(entry.period)}`,
      description: `${entry.item.name} is not paid this time.`,
      action: <ToastAction altText={`Undo skip for ${entry.item.name}`} onClick={() => change(entry.key, async () => update(entry.item, unskipPatch(await db.entities.RecurringExpense.get(entry.item.id) || entry.item, entry.period)), { title: "Skip undone" })}>Undo</ToastAction>,
    });
  });

  const unskip = (entry) => change(entry.key, () => update(entry.item, unskipPatch(entry.item, entry.period)), { title: "Skip undone" });

  const undoPaidEntry = async (entry) => {
    const made = entry.expense.id === expenseIdFor(entry.item, entry.period);
    if (!(await confirmAction({
      title: `Undo the payment for ${entry.item.name} (${formatDate(entry.period)})?`,
      description: made ? "The expense made when you marked it paid is deleted, so it no longer counts in Financials and Reports." : "The expense you linked stays in Expenses. It is only unlinked from this bill.",
      confirmLabel: "Undo paid",
      destructive: made,
    }))) return;
    change(entry.key, () => undoPaid(entry.item, entry.period, entry.expense), { title: "Payment undone" });
  };

  const saveItem = async (form) => {
    const existing = editing.item;
    const record = itemRecord(form, existing, today);
    if (existing) await db.entities.RecurringExpense.update(existing.id, record, { base: existing });
    else await db.entities.RecurringExpense.create(record);
    toast({ title: existing ? "Saved" : "Recurring expense added", description: existing ? "Unpaid and future dates use the new details." : `${record.name}: ${repeatLabel(record.repeat).toLowerCase()}, first due ${formatDate(record.first_due_date)}.` });
    await load();
  };

  const pause = (item) => change(item.id, () => update(item, pausePatch(item, today)), { title: `${item.name} paused`, description: "Nothing is due while it is paused." });
  const resume = (item) => change(item.id, () => update(item, resumePatch(item, today)), { title: `${item.name} resumed`, description: "Dates that fell during the pause are left out." });
  const stop = async (item) => {
    if (!(await confirmAction({
      title: `Stop ${item.name}?`,
      description: "Nothing is due after today. Payments already made stay in Expenses, and earlier unpaid dates can still be paid. It cannot be started again: add a new one instead.",
      confirmLabel: "Stop it",
      destructive: true,
    }))) return;
    change(item.id, () => update(item, stopPatch(item, today)), { title: `${item.name} stopped` });
  };

  // The oldest unpaid date first: an overdue one, else the next one to come.
  const nextDue = (item) => overdueBills([item], data.expenses, today)[0]
    || billEntries([item], data.expenses, today, addDaysISO(today, 800), today).find((entry) => entry.state !== "paid" && entry.state !== "skipped");

  if (state !== "ready") {
    return (
      <div>
        <PageHeader title="Recurring expenses" description="Bills you pay again and again" />
        <NotReadyPanel state={state} onRecheck={recheck} what="Recurring expenses" migration={RECURRING_EXPENSE_MIGRATION} />
      </div>
    );
  }

  const firstLoad = loading && loadedKeys.length === 0;
  const ready = has("items", "expenses");
  const rowProps = { onMarkPaid: (entry) => setPaying({ open: true, entry }), onConfirm: confirmPaid, onSkip: skip, onUnskip: unskip, onUndoPaid: undoPaidEntry };
  const sections = [
    { key: "overdue", title: "Overdue", entries: month.bills.filter((entry) => entry.state === "overdue") },
    { key: "due", title: "Still to pay this month", entries: month.bills.filter((entry) => entry.state === "due_soon" || entry.state === "upcoming") },
    { key: "paid", title: "Paid", entries: month.bills.filter((entry) => entry.state === "paid") },
    { key: "skipped", title: "Skipped this time", entries: month.bills.filter((entry) => entry.state === "skipped") },
  ].filter((section) => section.entries.length);
  const term = search.trim().toLowerCase();
  const listed = data.items
    .filter((item) => !term || [item.name, item.paid_to, formatExpenseCategory(item.category), item.notes].some((value) => String(value || "").toLowerCase().includes(term)))
    .sort((a, b) => (a.status === "stopped") - (b.status === "stopped") || String(a.name).localeCompare(String(b.name)));

  return (
    <div className="min-w-0">
      <PageHeader
        title="Recurring expenses"
        description="Bills you pay again and again. Nothing counts as spent until you mark it paid."
        action={<Button onClick={() => setEditing({ open: true, item: null, initial: null })}><Plus className="mr-2 h-4 w-4" /> Add</Button>}
      />
      <LoadFailureBanner failed={failures} onRetry={load} retrying={loading} />
      {firstLoad ? <ListSkeleton rows={4} label="Loading recurring expenses" /> : !ready ? <LoadErrorPanel what="recurring expenses" onRetry={load} retrying={loading} /> : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-4 flex h-auto w-full flex-wrap justify-start gap-1 sm:w-auto">
            <TabsTrigger value="this-month" className="min-h-11 md:min-h-9">This month</TabsTrigger>
            <TabsTrigger value="coming" className="min-h-11 md:min-h-9">Coming months</TabsTrigger>
            <TabsTrigger value="all" className="min-h-11 md:min-h-9">All recurring</TabsTrigger>
          </TabsList>

          <TabsContent value="this-month" className="space-y-4">
            {/* Stacked on phones so large amounts are never cut off. */}
            <section aria-label={`${monthLabel(month.month)} summary`} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <StatCard label="To pay" value={formatCurrency(month.toPay)} tone={month.toPay > 0 ? "warning" : "default"} hint="Bills and salaries not paid yet" />
              <StatCard label="Paid" value={formatCurrency(month.paid)} tone="success" />
              <StatCard label="Total" value={formatCurrency(month.total)} hint={monthLabel(month.month)} />
            </section>
            <MissingRateNotice notices={rateNotices(month.missing)} action={{ onClick: () => setTab("all"), label: "Add exchange rates" }} className="" />
            {sections.length ? sections.map((section) => (
              <section key={section.key} aria-label={section.title} className="rounded-xl border">
                <h3 className="border-b px-3 py-2 text-sm font-semibold">{section.title}</h3>
                <ul>{section.entries.map((entry) => <BillRow key={entry.key} entry={entry} busy={busyKey === entry.key} {...rowProps} />)}</ul>
              </section>
            )) : (
              <p className="rounded-xl border px-4 py-6 text-center text-sm text-muted-foreground">
                {data.items.length ? "No bills due this month." : "No recurring expenses yet. Add rent, software or any bill you pay again and again."}
              </p>
            )}
            <SalariesBlock month={month.month} entries={month.salaries} payroll={payrollLoaded} notSetUp={notSetUp} />
          </TabsContent>

          <TabsContent value="coming" className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Select value={months} onValueChange={setMonths}>
                <SelectTrigger className="w-40" aria-label="How many months"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="3">Next 3 months</SelectItem>
                  <SelectItem value="6">Next 6 months</SelectItem>
                  <SelectItem value="12">Next 12 months</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-sm">Average per month: <strong>{formatCurrency(coming.average)}</strong></p>
            </div>
            <p className="text-xs text-muted-foreground">Starts with this month. These are expected costs, not money spent: they never change Financials, Net Profit or Reports.</p>
            {!payrollLoaded ? <p className="text-sm text-muted-foreground">Salaries could not be loaded, so they are not included. Use Retry above.</p>
              : notSetUp && <p className="text-sm text-muted-foreground">Salaries are not set up yet, so they are not included. Add monthly salaries in <Link to="/payroll" className="font-medium text-primary underline">Payroll</Link>.</p>}
            <MissingRateNotice notices={rateNotices(coming.missing)} action={{ onClick: () => setTab("all"), label: "Add exchange rates" }} className="" />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {coming.months.map((entry) => {
                const open = openMonth === entry.month;
                return (
                  <div key={entry.month} className="min-w-0 rounded-xl border">
                    <button type="button" className="flex w-full min-w-0 items-start justify-between gap-2 p-4 text-left" aria-expanded={open} onClick={() => setOpenMonth(open ? "" : entry.month)}>
                      <span className="min-w-0">
                        <span className="block text-sm text-muted-foreground">{monthLabel(entry.month)}</span>
                        <span className="block text-xl font-semibold">{formatCurrency(entry.total)}</span>
                      </span>
                      {open ? <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />}
                    </button>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 pb-4 text-sm">
                      {GROUPS.map((group) => (
                        <React.Fragment key={group.key}>
                          <dt className="text-muted-foreground">{group.label}</dt>
                          <dd className="text-right">{formatCurrency(entry.groups[group.key])}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                    {entry.missing.length > 0 && <p className="px-4 pb-3 text-xs text-amber-700 dark:text-amber-400">{entry.missing.length} missing an exchange rate, not added.</p>}
                    {open && (
                      <ul className="border-t">
                        {entry.entries.length ? entry.entries.map((line) => (
                          <li key={line.key} className="flex flex-wrap justify-between gap-x-3 px-4 py-2 text-sm">
                            <span className="min-w-0 break-words">{line.kind === "salary" ? `${line.name} (salary)` : line.item.name}<span className="block text-xs text-muted-foreground">{line.kind === "salary" ? (line.source === "payslip" ? "From the payslip" : "Monthly salary") : `Due ${formatDate(line.period)}${line.state === "paid" ? " · Paid" : ""}`}</span></span>
                            <span className="shrink-0">{line.kind === "salary" ? formatCurrency(line.amount, line.currency) : money(line)}</span>
                          </li>
                        )) : <li className="px-4 py-2 text-sm text-muted-foreground">Nothing due.</li>}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="all" className="space-y-4">
            <div className="relative max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, paid to or category" aria-label="Search recurring expenses" className="pl-9" />
            </div>
            {listed.length ? (
              <ul className="rounded-xl border">
                {listed.map((item) => {
                  const next = item.status !== "paused" ? nextDue(item) : null;
                  return (
                    <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-3 first:border-t-0">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="break-words text-sm font-medium">{item.name}{item.status !== "active" && <Badge variant="outline" className="ml-2">{STATUS_LABELS[item.status]}</Badge>}</p>
                        <p className="break-words text-xs text-muted-foreground">
                          {[item.paid_to, formatExpenseCategory(item.category), repeatLabel(item.repeat), methodLabel(item.payment_method), item.auto_paid ? "Paid automatically" : ""].filter(Boolean).join(" · ")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {item.status === "stopped" ? `Stopped ${formatDate(item.stopped_on)}${next?.state === "overdue" ? ` · Overdue since ${formatDate(next.period)}` : ""}` : item.status === "paused" ? "Paused: nothing is due" : next?.state === "overdue" ? `Overdue since ${formatDate(next.period)}` : next ? `Next due ${formatDate(next.period)}` : "No more due dates"}
                          {item.end_date ? ` · Ends ${formatDate(item.end_date)}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 text-sm font-semibold">{item.amount_type === "estimate" ? "about " : ""}{formatCurrency(item.amount, item.currency)}</span>
                      <RowActions
                        name={item.name}
                        className="ml-auto"
                        main={item.status !== "stopped" ? { label: "Edit", icon: Pencil, onClick: () => setEditing({ open: true, item, initial: null }), disabled: busyKey === item.id } : null}
                        items={[
                          item.status === "active" && { label: "Pause", icon: Pause, onSelect: () => pause(item) },
                          item.status === "paused" && { label: "Resume", icon: Play, onSelect: () => resume(item) },
                          item.status !== "stopped" && { label: "Stop", icon: Square, onSelect: () => stop(item), destructive: true, separatorBefore: true },
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-xl border px-4 py-6 text-center text-sm text-muted-foreground">{term ? "Nothing matches your search." : "No recurring expenses yet."}</p>
            )}
            <p className="flex items-center gap-2 text-xs text-muted-foreground"><Wallet className="h-4 w-4" aria-hidden="true" /> Salaries are not added here: they come from Payroll.</p>
          </TabsContent>
        </Tabs>
      )}

      <RecurringExpenseDialog
        open={editing.open}
        onOpenChange={(open) => setEditing((current) => ({ ...current, open }))}
        item={editing.item}
        initial={editing.initial}
        onSave={saveItem}
      />
      <MarkPaidDialog
        open={paying.open}
        onOpenChange={(open) => setPaying((current) => ({ ...current, open }))}
        entry={paying.entry}
        expenses={data.expenses}
        userId={user?.id}
        onDone={load}
      />
    </div>
  );
}
