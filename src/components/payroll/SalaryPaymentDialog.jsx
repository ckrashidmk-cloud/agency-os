import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { PAYMENT_METHODS, monthLabel, paymentProblem, payslipFigures, unlinkedPayrollExpenses } from "@/lib/payroll";

const NEW = "__new__";

/**
 * Record a salary payment. Before the first payroll expense of a month, it lists
 * Payroll expenses already logged that month, so one can be linked instead of
 * making a second.
 */
export default function SalaryPaymentDialog({ slip, open, onOpenChange, expenses = [], onSave }) {
  const [form, setForm] = useState({ date: todayISO(), amount: "", method: "", reference: "" });
  const [link, setLink] = useState(NEW);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const saved = useRef(false);
  useEffect(() => {
    if (!open || !slip) return;
    saved.current = false;
    setForm({ date: todayISO(), amount: String(payslipFigures(slip).balance || ""), method: slip.payment_method || "", reference: "" });
    setLink(NEW);
    setError("");
  }, [open, slip?.id]);
  if (!slip) return null;
  const candidates = unlinkedPayrollExpenses(expenses, (form.date || "").slice(0, 7));
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    // A second click while saving, or after it saved, does nothing.
    if (saving || saved.current) return;
    const problem = paymentProblem(form, slip);
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError("");
    try {
      await onSave(form, { linkExpenseId: link === NEW ? "" : link });
      saved.current = true;
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The payment could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Record salary payment</DialogTitle>
            <DialogDescription>{slip.person_name} · {monthLabel(slip.month)} · {formatCurrency(payslipFigures(slip).balance, slip.currency)} left to pay</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="salary-pay-date">Date paid</Label>
              <Input id="salary-pay-date" type="date" className="h-11 md:h-10" value={form.date} onChange={(event) => set("date", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="salary-pay-amount">Amount ({slip.currency})</Label>
              <Input id="salary-pay-amount" type="number" min="0" step="0.01" className="h-11 md:h-10" value={form.amount} onChange={(event) => set("amount", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="salary-pay-method">Method</Label>
              <Select value={form.method || undefined} onValueChange={(value) => set("method", value)}>
                <SelectTrigger id="salary-pay-method" className="h-11 md:h-10"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{PAYMENT_METHODS.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="salary-pay-reference">Reference</Label>
              <Input id="salary-pay-reference" maxLength={80} className="h-11 md:h-10" value={form.reference} onChange={(event) => set("reference", event.target.value)} placeholder="UTR or cheque number" />
            </div>
          </div>

          {candidates.length > 0 && (
            <fieldset className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
              <legend className="px-1 font-medium">Payroll expenses already logged in {monthLabel(form.date.slice(0, 7))}</legend>
              <p className="mb-2 text-xs text-amber-900 dark:text-amber-200">If one of these is this salary, link it, so it is not counted twice.</p>
              <div className="space-y-1">
                {[{ id: NEW, label: "Make a new Payroll expense for this payment" }, ...candidates.map((expense) => ({ id: expense.id, label: `Link: ${expense.description || "Payroll expense"} · ${formatCurrency(expense.amount, expense.currency || slip.currency)} · ${formatDate(expense.date_incurred)}` }))].map((option) => (
                  <label key={option.id} className="flex min-h-11 cursor-pointer items-center gap-2 md:min-h-8">
                    <input type="radio" name="salary-expense" value={option.id} checked={link === option.id} onChange={() => setLink(option.id)} />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Record payment"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
