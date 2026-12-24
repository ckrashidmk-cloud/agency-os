import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCurrency } from "@/lib/format";
import { DEDUCTIONS, EARNINGS, daysInMonth, leaveSuggestion, monthLabel, payslipFigures, payslipProblem } from "@/lib/payroll";

const FIELDS = [...EARNINGS, ...DEDUCTIONS].map(({ key }) => key);
const formFrom = (slip) => ({
  ...Object.fromEntries(FIELDS.map((key) => [key, slip?.[key] ? String(slip[key]) : ""])),
  unpaid_leave_days: slip?.unpaid_leave_days ? String(slip.unpaid_leave_days) : "",
  other_deductions_note: slip?.other_deductions_note || "",
});
const toNumbers = (form) => ({
  ...Object.fromEntries(FIELDS.map((key) => [key, form[key] === "" ? 0 : Number(form[key])])),
  unpaid_leave_days: form.unpaid_leave_days === "" ? 0 : Number(form.unpaid_leave_days),
  other_deductions_note: form.other_deductions_note.trim(),
});

/**
 * Edit one payslip. Every amount is typed: PF, ESI, professional tax and TDS
 * are never worked out. A paid payslip opens in "correct" mode, which needs a reason.
 */
export default function PayslipDialog({ slip, open, onOpenChange, advanceLeft = Infinity, onSave }) {
  const [form, setForm] = useState(formFrom(slip));
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setForm(formFrom(slip)); setReason(""); setError(""); } }, [open, slip?.id]);
  if (!slip) return null;
  const correcting = payslipFigures(slip).status === "paid";
  const values = { ...slip, ...toNumbers(form) };
  const figures = payslipFigures(values);
  const money = (value) => formatCurrency(value, slip.currency);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const suggestion = leaveSuggestion(values);

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    const problem = payslipProblem(values, { advanceLeft });
    if (problem) { setError(problem); return; }
    if (correcting && !reason.trim()) { setError("Give a reason for the correction."); return; }
    setSaving(true);
    setError("");
    try {
      await onSave(toNumbers(form), correcting ? reason.trim() : "");
      onOpenChange(false);
    } catch (saveError) {
      // What was typed stays in the form.
      setError(saveError?.message || "The payslip could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const field = ({ key, label }) => (
    <div key={key} className="grid gap-1.5">
      <Label htmlFor={`payslip-${key}`}>{label}</Label>
      <Input id={`payslip-${key}`} type="number" min="0" step="0.01" inputMode="decimal" className="h-11 md:h-10" value={form[key]} onChange={(event) => set(key, event.target.value)} placeholder="0" />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{correcting ? "Correct payslip" : "Edit payslip"}: {slip.person_name}</DialogTitle>
            <DialogDescription>
              {monthLabel(slip.month)} · amounts in {slip.currency}. Type every amount yourself: PF, ESI, professional tax and TDS are never worked out.
            </DialogDescription>
          </DialogHeader>

          {correcting && (
            <div className="mt-4 grid gap-1.5 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
              <Label htmlFor="payslip-reason">Reason for the correction</Label>
              <Textarea id="payslip-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
              <p className="text-xs text-amber-900 dark:text-amber-200">This payslip is paid, so it is locked. The reason is kept in its history.</p>
            </div>
          )}

          <fieldset className="mt-4 grid gap-3 sm:grid-cols-3">
            <legend className="mb-2 text-sm font-semibold">Earnings</legend>
            {EARNINGS.map(field)}
          </fieldset>

          <fieldset className="mt-4 grid gap-3 sm:grid-cols-3">
            <legend className="mb-2 text-sm font-semibold">Deductions</legend>
            <div className="grid gap-1.5">
              <Label htmlFor="payslip-unpaid_leave_days">Unpaid leave days</Label>
              <Input id="payslip-unpaid_leave_days" type="number" min="0" step="0.5" className="h-11 md:h-10" value={form.unpaid_leave_days} onChange={(event) => set("unpaid_leave_days", event.target.value)} placeholder="0" />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="payslip-leave_deduction">Unpaid leave deduction</Label>
              <div className="flex gap-2">
                <Input id="payslip-leave_deduction" type="number" min="0" step="0.01" className="h-11 md:h-10" value={form.leave_deduction} onChange={(event) => set("leave_deduction", event.target.value)} placeholder="0" />
                <Button type="button" variant="outline" className="h-11 shrink-0 md:h-10" disabled={!(suggestion > 0)} onClick={() => set("leave_deduction", String(suggestion))}>Work out</Button>
              </div>
              {suggestion > 0 && <p className="text-xs text-muted-foreground">Work out fills {money(suggestion)}: salary ÷ {daysInMonth(slip.month)} days × {values.unpaid_leave_days} days. Nothing is filled in until you click it.</p>}
            </div>
            {DEDUCTIONS.filter(({ key }) => key !== "leave_deduction").map(field)}
            <div className="grid gap-1.5 sm:col-span-3">
              <Label htmlFor="payslip-other-note">What the other deductions are for</Label>
              <Input id="payslip-other-note" maxLength={200} className="h-11 md:h-10" value={form.other_deductions_note} onChange={(event) => set("other_deductions_note", event.target.value)} />
            </div>
            {Number.isFinite(advanceLeft) && <p className="text-xs text-muted-foreground sm:col-span-3">Salary advance left to recover: {money(Math.max(0, advanceLeft))}.</p>}
          </fieldset>

          <dl className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3 text-sm" aria-live="polite">
            <div><dt className="text-xs text-muted-foreground">Earnings</dt><dd className="font-semibold">{money(figures.earnings)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Deductions</dt><dd className="font-semibold">{money(figures.deductions)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Net pay</dt><dd className="font-semibold">{money(figures.net)}</dd></div>
          </dl>

          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : correcting ? "Save correction" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
