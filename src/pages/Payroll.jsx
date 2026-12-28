import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import PageHeader from "@/components/PageHeader";
import RowActions, { useIsPhone } from "@/components/RowActions";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import PayslipDialog from "@/components/payroll/PayslipDialog";
import SalaryPaymentDialog from "@/components/payroll/SalaryPaymentDialog";
import PersonDialog from "@/components/payroll/PersonDialog";
import AdvanceDialog from "@/components/payroll/AdvanceDialog";
import StatutoryPaymentDialog from "@/components/payroll/StatutoryPaymentDialog";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import { CheckCircle2, FileDown, Pencil, Plus, Trash2, UserPlus, Wallet } from "lucide-react";
import { formatCurrency, formatDate, monthISO } from "@/lib/format";
import { agencyDetails } from "@/lib/invoiceDocument";
import { loadSettled } from "@/lib/loadSettled";
import { noticeStaleBuild } from "@/lib/staleBuild";
import {
  DEFAULT_PAYSLIP_PREFIX, PAYROLL_MIGRATION, STATUS_LABELS, advanceBalance, advanceExpenseId, expenseIdFor, monthLabel, payableIn, paymentLine,
  paymentMethodLabel, payrollPeople, payslipFigures, statutoryOwed,
} from "@/lib/payroll";
import {
  approvePayslip, correctPayslip, deleteAdvance, deleteDraftPayslip, ensureAdvanceExpense, ensureExpense, recordAdvance,
  recordSalaryPayment, recordStatutoryPayment, removeSalaryPayment, savePayslip, startMonth,
} from "@/lib/payrollActions";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "month", label: "Month" },
  { id: "people", label: "People" },
  { id: "advances", label: "Advances" },
  { id: "government", label: "Government" },
];

async function downloadPayslip(slip, settings, toast) {
  try {
    const [{ buildPayslipPdf }, { loadLogo }] = await Promise.all([import("@/lib/payslipPdf"), import("@/lib/pdfAssets")]);
    const agency = agencyDetails(settings);
    const logo = await loadLogo(agency.logoUrl || "").catch(() => null);
    const name = `${slip.payslip_number || `payslip-${slip.month}`}-${slip.person_name || ""}`.replace(/[^A-Za-z0-9-]+/g, "-");
    buildPayslipPdf(slip, { agency, logo }).save(`${name}.pdf`);
  } catch (error) {
    console.error("Payslip PDF failed:", error);
    if (noticeStaleBuild(error)) return;
    toast({ title: "Could not make the payslip", description: error?.message || "Please try again.", variant: "destructive" });
  }
}

function Money({ value, currency, strong = false }) {
  return <span className={cn("tabular-nums", strong && "font-semibold")}>{formatCurrency(value, currency)}</span>;
}

// --- Staff: their own payslips -------------------------------------------------------

function MyPayslips({ userId }) {
  const { settings } = useWorkspaceSettings();
  const { toast } = useToast();
  const [slips, setSlips] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    try {
      // The database sends staff only their own approved or paid payslips; checked here as well.
      const rows = await db.entities.Payslip.list("-month", 200);
      setSlips((rows || []).filter((slip) => slip.user_id === userId && slip.status !== "draft"));
    } catch (error) {
      console.error("Payslips load failed:", error);
      setFailed(true);
    }
  };
  useEffect(() => { load(); }, [userId]);
  return (
    <div>
      <PageHeader title="My payslips" description="Your approved and paid payslips. Only you and admins can see them." />
      {failed ? <LoadErrorPanel what="your payslips" onRetry={load} />
        : slips === null ? <ListSkeleton rows={3} label="Loading payslips" />
          : slips.length === 0 ? <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No payslips yet.</p>
            : (
              <ul className="divide-y rounded-xl border" aria-label="My payslips">
                {slips.map((slip) => {
                  const figures = payslipFigures(slip);
                  return (
                    <li key={slip.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div>
                        <p className="font-medium">{monthLabel(slip.month)}</p>
                        <p className="text-xs text-muted-foreground">{slip.payslip_number} · net <Money value={figures.net} currency={slip.currency} /> · paid <Money value={figures.paid} currency={slip.currency} /></p>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={figures.status} label={STATUS_LABELS[figures.status]} />
                        <Button variant="outline" className="h-11 md:h-9" onClick={() => downloadPayslip(slip, settings, toast)} aria-label={`Download payslip for ${monthLabel(slip.month)}`}><FileDown className="mr-1.5 h-4 w-4" aria-hidden="true" />Payslip</Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
    </div>
  );
}

// --- Admin -------------------------------------------------------------------------

function PaymentsList({ slip, expenses, onRemove, onRetryExpense }) {
  const [removing, setRemoving] = useState(null);
  const [reason, setReason] = useState("");
  const locked = payslipFigures(slip).status === "paid";
  if (!(slip.payments || []).length) return null;
  const expenseIds = new Set(expenses.map((expense) => expense.id));
  return (
    <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
      {slip.payments.map((payment) => (
        <li key={payment.id} className="flex flex-wrap items-center gap-2">
          <span>{paymentLine(payment, slip.currency)}</span>
          {payment.expense_id && !expenseIds.has(payment.expense_id) && (
            <Button size="sm" variant="link" className="h-auto p-0 text-amber-800 dark:text-amber-300" onClick={() => onRetryExpense(slip, payment)}>Expense not recorded: try again</Button>
          )}
          {removing === payment.id ? (
            <span className="flex w-full flex-wrap items-end gap-2">
              {locked && (
                <span className="grid gap-1">
                  <Label htmlFor={`remove-reason-${payment.id}`} className="text-xs">Reason (this payslip is paid)</Label>
                  <Textarea id={`remove-reason-${payment.id}`} rows={1} value={reason} onChange={(event) => setReason(event.target.value)} className="min-h-9" />
                </span>
              )}
              <Button size="sm" variant="destructive" disabled={locked && !reason.trim()} onClick={async () => { await onRemove(slip, payment, reason); setRemoving(null); setReason(""); }}>Remove payment</Button>
              <Button size="sm" variant="outline" onClick={() => { setRemoving(null); setReason(""); }}>Keep it</Button>
            </span>
          ) : (
            <Button size="sm" variant="link" className="h-auto p-0 text-destructive" onClick={() => setRemoving(payment.id)} aria-label={`Remove payment of ${formatCurrency(payment.amount, slip.currency)} on ${formatDate(payment.date)}`}>Remove</Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The main action and the menu for one payslip, the same on the table and on phone cards. */
function slipActions(slip, actions, busy) {
  const figures = payslipFigures(slip);
  const pdf = { label: "Download payslip", onSelect: () => actions.pdf(slip), icon: FileDown };
  const items = figures.status === "draft"
    ? [{ label: "Approve", onSelect: () => actions.approve(slip), icon: CheckCircle2, disabled: Boolean(busy) }, { label: "Delete draft", onSelect: () => actions.remove(slip), icon: Trash2, destructive: true, separatorBefore: true }]
    : figures.status === "paid"
      ? [{ label: "Correct", onSelect: () => actions.edit(slip), icon: Pencil }]
      : [{ label: "Edit", onSelect: () => actions.edit(slip), icon: Pencil }, pdf];
  const main = figures.status === "draft" ? { label: "Edit", onClick: () => actions.edit(slip), icon: Pencil }
    : figures.status === "paid" ? { label: "Payslip", onClick: () => actions.pdf(slip), icon: FileDown }
      : { label: "Record payment", onClick: () => actions.pay(slip), icon: Wallet };
  return { figures, main, items };
}

function MonthTab({ month, setMonth, people, payslips, expenses, reload, actions }) {
  const phone = useIsPhone();
  const [busy, setBusy] = useState("");
  const { toast } = useToast();
  const slips = payslips.filter((slip) => slip.month === month).sort((a, b) => (a.person_name || "").localeCompare(b.person_name || ""));
  const have = new Set(slips.map((slip) => slip.person_key));
  const waiting = payableIn(people, month).filter((person) => !have.has(person.key));
  const totals = slips.reduce((sum, slip) => {
    const figures = payslipFigures(slip);
    return { net: sum.net + figures.net, paid: sum.paid + figures.paid, balance: sum.balance + figures.balance };
  }, { net: 0, paid: 0, balance: 0 });
  const currencies = [...new Set(slips.map((slip) => slip.currency))];

  const start = async () => {
    if (busy) return;
    setBusy("start");
    try {
      const result = await startMonth(month, people, payslips);
      const parts = [`${result.created.length} draft payslip${result.created.length === 1 ? "" : "s"} made`];
      if (result.skipped) parts.push(`${result.skipped} already had one`);
      toast({ title: `Payroll for ${monthLabel(month)}`, description: `${parts.join("; ")}.` });
      if (result.failed.length) toast({ title: "Some payslips were not made", description: result.failed.map((item) => `${item.name}: ${item.message}`).join(" "), variant: "destructive" });
      await reload();
    } catch (error) {
      toast({ title: "Payroll was not started", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy("");
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="payroll-month">Month</Label>
          <Input id="payroll-month" type="month" className="h-11 w-48 md:h-10" value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} />
        </div>
        {waiting.length > 0 && (
          <Button className="h-11 md:h-10" onClick={start} disabled={busy === "start"}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />{busy === "start" ? "Starting…" : slips.length ? `Add ${waiting.length} missing payslip${waiting.length === 1 ? "" : "s"}` : `Start payroll for ${monthLabel(month)}`}
          </Button>
        )}
      </div>
      {waiting.length > 0 && <p className="mb-3 text-sm text-muted-foreground">Not started for: {waiting.map((person) => person.name).join(", ")}.</p>}

      {slips.length === 0 ? (
        <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">{waiting.length ? `No payslips for ${monthLabel(month)} yet.` : "No one with a salary is set up for this month. Add salaries on People."}</p>
      ) : phone ? (
        <>
          <ul className="space-y-3" aria-label={`Payslips for ${monthLabel(month)}`}>
            {slips.map((slip) => {
              const { figures, main, items } = slipActions(slip, actions, busy);
              return (
                <li key={slip.id} className="min-w-0 rounded-xl border bg-card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{slip.person_name}</p>
                      <p className="break-words text-xs text-muted-foreground">{slip.payslip_number || "Not numbered until approved"}{slip.payment_method ? ` · ${paymentMethodLabel(slip.payment_method)}` : ""}</p>
                    </div>
                    <StatusBadge status={figures.status} label={STATUS_LABELS[figures.status]} />
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                    <div><dt className="text-xs text-muted-foreground">Earnings</dt><dd><Money value={figures.earnings} currency={slip.currency} /></dd></div>
                    <div><dt className="text-xs text-muted-foreground">Deductions</dt><dd><Money value={figures.deductions} currency={slip.currency} /></dd></div>
                    <div><dt className="text-xs text-muted-foreground">Net pay</dt><dd><Money value={figures.net} currency={slip.currency} strong /></dd></div>
                    <div><dt className="text-xs text-muted-foreground">Paid</dt><dd><Money value={figures.paid} currency={slip.currency} /></dd></div>
                    <div className="col-span-2"><dt className="text-xs text-muted-foreground">Balance</dt><dd><Money value={figures.balance} currency={slip.currency} strong /></dd></div>
                  </dl>
                  <PaymentsList slip={slip} expenses={expenses} onRemove={actions.removePayment} onRetryExpense={actions.retryExpense} />
                  {(slip.corrections || []).length > 0 && <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">Corrected: {slip.corrections.at(-1).reason}</p>}
                  <RowActions name={slip.person_name || "payslip"} main={main} items={items} className="mt-3 justify-start" />
                </li>
              );
            })}
          </ul>
          {currencies.length === 1 && (
            <dl className="mt-3 grid grid-cols-3 gap-2 rounded-xl border bg-muted/40 p-3 text-sm font-semibold" aria-label={`Total for ${monthLabel(month)}`}>
              <div><dt className="text-xs font-normal text-muted-foreground">Net pay</dt><dd><Money value={totals.net} currency={currencies[0]} /></dd></div>
              <div><dt className="text-xs font-normal text-muted-foreground">Paid</dt><dd><Money value={totals.paid} currency={currencies[0]} /></dd></div>
              <div><dt className="text-xs font-normal text-muted-foreground">Balance</dt><dd><Money value={totals.balance} currency={currencies[0]} /></dd></div>
            </dl>
          )}
        </>
      ) : (
        <div className="relative overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-muted/50">
              <tr>
                {["Person", "Earnings", "Deductions", "Net pay", "Paid", "Balance", "Status", ""].map((heading, index) => (
                  <th key={heading || index} scope="col" className={cn("px-3 py-2 font-medium", index > 0 && index < 6 ? "text-right" : "text-left")}>{heading || <span className="sr-only">Actions</span>}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slips.map((slip) => {
                const { figures, main, items } = slipActions(slip, actions, busy);
                const name = slip.person_name || "payslip";
                return (
                  <tr key={slip.id} className="border-t align-top">
                    <td className="px-3 py-2">
                      <span className="font-medium">{slip.person_name}</span>
                      <span className="block text-xs text-muted-foreground">{slip.payslip_number || "Not numbered until approved"}{slip.payment_method ? ` · ${paymentMethodLabel(slip.payment_method)}` : ""}</span>
                      <PaymentsList slip={slip} expenses={expenses} onRemove={actions.removePayment} onRetryExpense={actions.retryExpense} />
                      {(slip.corrections || []).length > 0 && <span className="mt-1 block text-xs text-amber-800 dark:text-amber-300">Corrected: {slip.corrections.at(-1).reason}</span>}
                    </td>
                    <td className="px-3 py-2 text-right"><Money value={figures.earnings} currency={slip.currency} /></td>
                    <td className="px-3 py-2 text-right"><Money value={figures.deductions} currency={slip.currency} /></td>
                    <td className="px-3 py-2 text-right"><Money value={figures.net} currency={slip.currency} strong /></td>
                    <td className="px-3 py-2 text-right"><Money value={figures.paid} currency={slip.currency} /></td>
                    <td className="px-3 py-2 text-right"><Money value={figures.balance} currency={slip.currency} strong /></td>
                    <td className="px-3 py-2"><StatusBadge status={figures.status} label={STATUS_LABELS[figures.status]} /></td>
                    <td className="px-3 py-2"><RowActions name={name} main={main} items={items} /></td>
                  </tr>
                );
              })}
            </tbody>
            {currencies.length === 1 && (
              <tfoot>
                <tr className="border-t bg-muted/40 font-semibold">
                  <td className="px-3 py-2" colSpan={3}>Total for {monthLabel(month)}</td>
                  <td className="px-3 py-2 text-right"><Money value={totals.net} currency={currencies[0]} /></td>
                  <td className="px-3 py-2 text-right"><Money value={totals.paid} currency={currencies[0]} /></td>
                  <td className="px-3 py-2 text-right"><Money value={totals.balance} currency={currencies[0]} /></td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Draft → Approved (numbered) → Paid. Paid payslips are locked: Correct asks for a reason. Each salary payment makes one Payroll expense, or links one you already logged that month.</p>
    </div>
  );
}

function PeopleTab({ people, onEdit, onAdd }) {
  const phone = useIsPhone();
  return (
    <div>
      <div className="mb-3 flex justify-end">
        <Button className="h-11 md:h-10" onClick={onAdd}><UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add person without a login</Button>
      </div>
      {phone ? (
        <ul className="space-y-3" aria-label="People">
          {people.map((person) => (
            <li key={person.key} className={cn("min-w-0 rounded-xl border bg-card p-4", !person.active && "text-muted-foreground")}>
              <p className="break-words font-medium">{person.name}</p>
              <p className="text-xs text-muted-foreground">{person.kind === "user" ? "Has a login" : "No login"}{person.active ? "" : " · inactive"}</p>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                <div><dt className="text-xs text-muted-foreground">Monthly salary</dt><dd>{person.monthly_salary > 0 ? <Money value={person.monthly_salary} currency={person.currency} /> : <span className="text-amber-800 dark:text-amber-300">No salary set</span>}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Joined</dt><dd>{person.joining_date ? formatDate(person.joining_date) : "—"}</dd></div>
                <div className="col-span-2"><dt className="text-xs text-muted-foreground">Payment method</dt><dd>{paymentMethodLabel(person.payment_method) || "—"}</dd></div>
              </dl>
              <Button variant="outline" className="mt-3 h-11" onClick={() => onEdit(person)} aria-label={`Salary setup for ${person.name}`}><Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />Edit</Button>
            </li>
          ))}
          {people.length === 0 && <li className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No team members yet.</li>}
        </ul>
      ) : (
      <div className="relative overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-muted/50">
            <tr>{["Person", "Monthly salary", "Joined", "Payment method", ""].map((heading, index) => <th key={heading || index} scope="col" className={cn("px-3 py-2 text-left font-medium", index === 1 && "text-right")}>{heading || <span className="sr-only">Actions</span>}</th>)}</tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.key} className={cn("border-t", !person.active && "text-muted-foreground")}>
                <td className="px-3 py-2">
                  <span className="font-medium">{person.name}</span>
                  <span className="block text-xs text-muted-foreground">{person.kind === "user" ? "Has a login" : "No login"}{person.active ? "" : " · inactive"}</span>
                </td>
                <td className="px-3 py-2 text-right">{person.monthly_salary > 0 ? <Money value={person.monthly_salary} currency={person.currency} /> : <span className="text-amber-800 dark:text-amber-300">No salary set</span>}</td>
                <td className="px-3 py-2">{person.joining_date ? formatDate(person.joining_date) : "—"}</td>
                <td className="px-3 py-2">{paymentMethodLabel(person.payment_method) || "—"}</td>
                <td className="px-3 py-2 text-right"><Button variant="outline" className="h-11 md:h-9" onClick={() => onEdit(person)} aria-label={`Salary setup for ${person.name}`}><Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />Edit</Button></td>
              </tr>
            ))}
            {people.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">No team members yet.</td></tr>}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}

function AdvancesTab({ people, advances, payslips, expenses, onAdd, onDelete, onRecordExpense }) {
  const expenseIds = new Set(expenses.map((expense) => expense.id));
  const keys = [...new Set(advances.map((advance) => advance.person_key))];
  return (
    <div>
      <div className="mb-3 flex justify-end">
        <Button className="h-11 md:h-10" onClick={onAdd}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Record an advance</Button>
      </div>
      {keys.length === 0 ? <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No salary advances.</p> : (
        <div className="space-y-3">
          {keys.map((key) => {
            const person = people.find((item) => item.key === key);
            const list = advances.filter((advance) => advance.person_key === key).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
            const currency = list[0]?.currency || person?.currency;
            const balance = advanceBalance(key, advances, payslips);
            return (
              <section key={key} className="rounded-xl border p-4" aria-label={`Advances for ${person?.name || list[0]?.person_name}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-heading font-semibold">{person?.name || list[0]?.person_name}</h3>
                  <p className="text-sm">Given <Money value={balance.given} currency={currency} /> · recovered <Money value={balance.recovered} currency={currency} /> · <strong>left <Money value={balance.left} currency={currency} /></strong></p>
                </div>
                <ul className="mt-2 divide-y text-sm">
                  {list.map((advance) => (
                    <li key={advance.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        {formatDate(advance.date)} · <Money value={advance.amount} currency={advance.currency} />{advance.note ? ` · ${advance.note}` : ""}
                        {advance.expense_id && expenseIds.has(advance.expense_id)
                          ? <span className="block text-xs text-muted-foreground">{advance.expense_id === advanceExpenseId(advance) ? "Counted as a Payroll expense" : "Linked to a Payroll expense you logged"}</span>
                          : <Button size="sm" variant="link" className="block h-auto p-0 text-amber-800 dark:text-amber-300" onClick={() => onRecordExpense(advance)}>Not counted as an expense yet: record it</Button>}
                      </span>
                      <Button size="sm" variant="ghost" className="h-11 text-destructive md:h-8" onClick={() => onDelete(advance)} aria-label={`Delete advance of ${formatCurrency(advance.amount, advance.currency)} on ${formatDate(advance.date)}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs text-muted-foreground">Recovered counts approved and paid payslips.</p>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function GovernmentTab({ payslips, expenses, onPay }) {
  const months = [...new Set(payslips.filter((slip) => slip.status && slip.status !== "draft").map((slip) => slip.month))].sort().reverse();
  const groups = months.flatMap((month) => {
    const currencies = [...new Set(payslips.filter((slip) => slip.month === month).map((slip) => slip.currency))];
    return currencies.map((currency) => ({ month, currency, ...statutoryOwed({ payslips, expenses, currency, inMonth: (value) => value === month }) }));
  }).filter((group) => group.rows.length);
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">PF, ESI, professional tax and TDS deducted from salaries belong to the government until you pay them. Record each payment here: it becomes a Payroll expense. Until then, Reports show it as “Deducted, still to be paid to the government”.</p>
      {groups.length === 0 ? <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">Nothing has been deducted on approved payslips.</p> : (
        <div className="space-y-3">
          {groups.map((group) => (
            <section key={`${group.month}-${group.currency}`} className="rounded-xl border" aria-label={`Deductions for ${monthLabel(group.month)}`}>
              <h3 className="px-4 pt-4 font-heading font-semibold">{monthLabel(group.month)}{group.left > 0 ? <span className="ml-2 text-sm font-normal text-amber-800 dark:text-amber-300">{formatCurrency(group.left, group.currency)} still to pay</span> : <span className="ml-2 text-sm font-normal text-muted-foreground">All paid</span>}</h3>
              <div className="relative overflow-x-auto">
                <table className="mt-2 w-full min-w-[560px] text-sm">
                  <thead className="bg-muted/50"><tr>{["Deduction", "Deducted", "Paid to the government", "Still to pay", ""].map((heading, index) => <th key={heading || index} scope="col" className={cn("px-3 py-2 font-medium", index > 0 && index < 4 ? "text-right" : "text-left")}>{heading || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr key={row.key} className="border-t">
                        <td className="px-3 py-2">{row.label}</td>
                        <td className="px-3 py-2 text-right"><Money value={row.deducted} currency={group.currency} /></td>
                        <td className="px-3 py-2 text-right"><Money value={row.paid} currency={group.currency} /></td>
                        <td className="px-3 py-2 text-right"><Money value={row.left} currency={group.currency} strong /></td>
                        <td className="px-3 py-2 text-right">{row.left > 0 && <Button variant="outline" className="h-11 md:h-9" onClick={() => onPay({ ...row, month: group.month })} aria-label={`Record ${row.label} payment for ${monthLabel(group.month)}`}>Record payment</Button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function AdminPayroll({ user }) {
  const { settings } = useWorkspaceSettings();
  const { toast } = useToast();
  const ready = useMigrationReady(user.id, PAYROLL_MIGRATION);
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = TABS.some((item) => item.id === searchParams.get("tab")) ? searchParams.get("tab") : "month";
  const month = /^\d{4}-\d{2}$/.test(searchParams.get("month") || "") ? searchParams.get("month") : monthISO();
  const setParam = (key, value) => setSearchParams((params) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); return next; }, { replace: true });

  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState([]);
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
  const [personDialog, setPersonDialog] = useState({ open: false, person: null });
  const [advanceOpen, setAdvanceOpen] = useState(false);
  const [owed, setOwed] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed: failures } = await loadSettled({
        users: { label: "Team members", load: () => db.entities.User.list() },
        people: { label: "People without a login", load: () => db.entities.PayrollPerson.list() },
        payslips: { label: "Payslips", load: () => db.entities.Payslip.list("-month", 2000) },
        advances: { label: "Salary advances", load: () => db.entities.SalaryAdvance.list("-date", 1000) },
        expenses: { label: "Expenses", load: () => db.entities.Expense.list("-date_incurred", 2000) },
      });
      setData((current) => ({ ...current, ...values }));
      setFailed(failures);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { if (ready.state === "ready") load(); }, [ready.state]);

  const people = useMemo(() => payrollPeople(data.users || [], data.people || []), [data.users, data.people]);
  const payslips = data.payslips || [];
  const advances = data.advances || [];
  const expenses = data.expenses || [];
  const fail = (title) => (error) => toast({ title, description: error?.message || "Please try again.", variant: "destructive" });

  if (ready.state !== "ready") {
    return (
      <div>
        <PageHeader title="Payroll" description="Salaries, payslips and salary advances. Only admins can see this." />
        <NotReadyPanel state={ready.state} onRecheck={ready.recheck} what="Salaries and payslips" migration={PAYROLL_MIGRATION} />
      </div>
    );
  }

  const advanceLeftFor = (slip) => advanceBalance(slip.person_key, advances, payslips, { excludeId: slip.id, includeDrafts: true }).left;
  const actions = {
    edit: setEditing,
    pay: setPaying,
    pdf: (slip) => downloadPayslip(slip, settings, toast),
    approve: async (slip) => {
      try {
        await approvePayslip(slip, { prefix: settings.payslip_prefix || DEFAULT_PAYSLIP_PREFIX, advances, payslips });
        toast({ title: "Payslip approved", description: `${slip.person_name}, ${monthLabel(slip.month)}.` });
        await load();
      } catch (error) { fail("Not approved")(error); }
    },
    remove: async (slip) => {
      if (!(await confirmAction({ title: `Delete the draft payslip for ${slip.person_name}?`, description: `${monthLabel(slip.month)}, net ${formatCurrency(payslipFigures(slip).net, slip.currency)}. You can start it again later.`, confirmLabel: "Delete draft", destructive: true }))) return;
      try { await deleteDraftPayslip(slip); await load(); } catch (error) { fail("Not deleted")(error); }
    },
    removePayment: async (slip, payment, reason) => {
      try {
        await removeSalaryPayment(slip, payment.id, { reason, by: user.email || user.id });
        toast({ title: "Payment removed", description: payment.expense_id === expenseIdFor(slip, payment) ? "Its Payroll expense was deleted too." : "The expense it was linked to is kept, and no longer linked." });
        await load();
      } catch (error) { fail("Payment not removed")(error); }
    },
    retryExpense: async (slip, payment) => {
      try { await ensureExpense(slip, payment); await load(); } catch (error) { fail("Expense not recorded")(error); }
    },
  };

  return (
    <div>
      <PageHeader title="Payroll" description="Salaries, payslips and salary advances. Only admins can see this; staff see only their own payslips." />
      <LoadFailureBanner failed={failed} onRetry={load} retrying={loading} />

      <div role="tablist" aria-label="Payroll" className="relative mb-4 flex max-w-full gap-1 overflow-x-auto overscroll-x-contain rounded-lg bg-muted p-1">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={item.id === tab} onClick={() => setParam("tab", item.id === "month" ? "" : item.id)}
            className={cn("min-h-11 shrink-0 rounded-md px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9", item.id === tab ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            {item.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={TABS.find((item) => item.id === tab).label}>
        {loading && !Object.keys(data).length ? <ListSkeleton rows={5} label="Loading payroll" />
          : !("payslips" in data) || !("users" in data) || !("people" in data) ? <LoadErrorPanel what="payroll" onRetry={load} retrying={loading} />
            : tab === "people" ? <PeopleTab people={people} onEdit={(person) => setPersonDialog({ open: true, person })} onAdd={() => setPersonDialog({ open: true, person: null })} />
              : tab === "advances" ? (
                <AdvancesTab people={people} advances={advances} payslips={payslips} expenses={expenses} onAdd={() => setAdvanceOpen(true)} onRecordExpense={async (advance) => {
                  try { await ensureAdvanceExpense(advance); toast({ title: "Advance counted as a Payroll expense" }); await load(); } catch (error) { fail("Expense not recorded")(error); }
                }} onDelete={async (advance) => {
                  const after = advanceBalance(advance.person_key, advances.filter((item) => item.id !== advance.id), payslips);
                  if (after.left < 0) { toast({ title: "Not deleted", description: "Part of this advance is already recovered on payslips.", variant: "destructive" }); return; }
                  const own = (advance.expense_id || advanceExpenseId(advance)) === advanceExpenseId(advance);
                  if (!(await confirmAction({ title: `Delete the advance of ${formatCurrency(advance.amount, advance.currency)} to ${advance.person_name}?`, description: `Given on ${formatDate(advance.date)}. ${own ? "Its Payroll expense is deleted too." : "The expense you linked it to is kept, and no longer linked."}`, confirmLabel: "Delete advance", destructive: true }))) return;
                  try { await deleteAdvance(advance); await load(); } catch (error) { fail("Not deleted")(error); }
                }} />
              )
                : tab === "government" ? <GovernmentTab payslips={payslips} expenses={expenses} onPay={setOwed} />
                : <MonthTab month={month} setMonth={(value) => setParam("month", value)} people={people} payslips={payslips} expenses={expenses} reload={load} actions={actions} />}
      </div>

      <PayslipDialog
        slip={editing}
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        advanceLeft={editing ? advanceLeftFor(editing) : Infinity}
        onSave={async (changes, reason) => {
          if (reason) await correctPayslip(editing, changes, reason, { by: user.email || user.id, advances, payslips });
          else await savePayslip(editing, changes, { advances, payslips });
          toast({ title: reason ? "Correction saved" : "Payslip saved" });
          await load();
        }}
      />
      <SalaryPaymentDialog
        slip={paying}
        open={Boolean(paying)}
        onOpenChange={(open) => !open && setPaying(null)}
        expenses={expenses}
        onSave={async (form, options) => {
          const result = await recordSalaryPayment(paying, form, options);
          if (result.expenseError) toast({ title: "Payment saved, expense not recorded", description: "Use “Expense not recorded: try again” under the payment.", variant: "destructive" });
          else toast({ title: "Payment recorded", description: options.linkExpenseId ? "Linked to the Payroll expense you chose." : "A Payroll expense was added." });
          await load();
        }}
      />
      <PersonDialog
        person={personDialog.person}
        open={personDialog.open}
        onOpenChange={(open) => setPersonDialog((current) => ({ ...current, open }))}
        onSave={async (changes) => {
          const person = personDialog.person;
          // The stored record as loaded (not the payroll view of it), so only real changes count.
          if (person?.kind === "user") await db.entities.User.update(person.id, changes, { base: (data.users || []).find((item) => item.id === person.id) });
          else if (person) await db.entities.PayrollPerson.update(person.id, changes, { base: (data.people || []).find((item) => item.id === person.id) });
          else await db.entities.PayrollPerson.create(changes);
          toast({ title: "Salary setup saved" });
          await load();
        }}
      />
      <AdvanceDialog
        open={advanceOpen}
        onOpenChange={setAdvanceOpen}
        people={people.filter((person) => person.active)}
        expenses={expenses}
        onSave={async (advance, options) => {
          const result = await recordAdvance(advance, options);
          if (result.expenseError) toast({ title: "Advance saved, expense not recorded", description: "Use “Not counted as an expense yet: record it” under the advance.", variant: "destructive" });
          else toast({ title: "Advance recorded", description: options.linkExpenseId ? "Linked to the Payroll expense you chose." : "Counted as a Payroll expense on the date given." });
          await load();
        }}
      />
      <StatutoryPaymentDialog
        owed={owed}
        open={Boolean(owed)}
        onOpenChange={(open) => !open && setOwed(null)}
        onSave={async (payment) => { await recordStatutoryPayment(payment); toast({ title: "Payment to the government recorded", description: "Added as a Payroll expense." }); await load(); }}
      />
    </div>
  );
}

export default function Payroll() {
  const { user } = useAuth();
  if (!user) return null;
  if (user.role === "admin") return <AdminPayroll user={user} />;
  // Customers never reach this page (StaffRoute), and never see payslips.
  return user.role === "user" ? <MyPayslips userId={user.id} /> : null;
}
