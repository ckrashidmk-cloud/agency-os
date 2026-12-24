import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency, todayISO } from "@/lib/format";
import { monthLabel } from "@/lib/payroll";

/** Pay over PF, ESI, professional tax or TDS deducted from salaries: recorded as a Payroll expense. */
export default function StatutoryPaymentDialog({ owed, open, onOpenChange, onSave }) {
  const [form, setForm] = useState({ date: todayISO(), amount: "", reference: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open && owed) { setForm({ date: todayISO(), amount: String(Math.max(0, owed.left) || ""), reference: "" }); setError(""); } }, [open, owed?.key, owed?.month]);
  if (!owed) return null;
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    if (!(Number(form.amount) > 0)) { setError("Enter an amount greater than 0."); return; }
    if (Number(form.amount) > owed.left + 0.004) { setError(`Only ${formatCurrency(owed.left, owed.currency)} is still to be paid for ${monthLabel(owed.month)}.`); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) { setError("Choose the date it was paid."); return; }
    setSaving(true);
    setError("");
    try {
      await onSave({ type: owed.key, month: owed.month, currency: owed.currency, date: form.date, amount: Number(form.amount), reference: form.reference });
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The payment could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Pay {owed.label} to the government</DialogTitle>
            <DialogDescription>Deducted from salaries for {monthLabel(owed.month)}: {formatCurrency(owed.left, owed.currency)} still to be paid. It is recorded as a Payroll expense.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="statutory-date">Date paid</Label>
              <Input id="statutory-date" type="date" className="h-11 md:h-10" value={form.date} onChange={(event) => set("date", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="statutory-amount">Amount ({owed.currency})</Label>
              <Input id="statutory-amount" type="number" min="0" step="0.01" className="h-11 md:h-10" value={form.amount} onChange={(event) => set("amount", event.target.value)} />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="statutory-reference">Challan or reference</Label>
              <Input id="statutory-reference" maxLength={80} className="h-11 md:h-10" value={form.reference} onChange={(event) => set("reference", event.target.value)} />
            </div>
          </div>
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
