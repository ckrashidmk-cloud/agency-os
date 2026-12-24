import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { todayISO } from "@/lib/format";
import ExpenseLinkChoice, { NEW_EXPENSE } from "@/components/payroll/ExpenseLinkChoice";

/** A salary advance given to someone. It is recovered on their payslips. */
export default function AdvanceDialog({ open, onOpenChange, people = [], expenses = [], onSave }) {
  const [form, setForm] = useState({ person_key: "", date: todayISO(), amount: "", note: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [link, setLink] = useState(NEW_EXPENSE);
  useEffect(() => { if (open) { setForm({ person_key: "", date: todayISO(), amount: "", note: "" }); setLink(NEW_EXPENSE); setError(""); } }, [open]);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const person = people.find((item) => item.key === form.person_key);

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    if (!person) { setError("Choose who the advance was given to."); return; }
    if (!(Number(form.amount) > 0)) { setError("Enter an amount greater than 0."); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) { setError("Choose the date it was given."); return; }
    setSaving(true);
    setError("");
    try {
      await onSave(
        { person_key: person.key, person_name: person.name, user_id: person.user_id || "", currency: person.currency, date: form.date, amount: Number(form.amount), note: form.note.trim() },
        { linkExpenseId: link === NEW_EXPENSE ? "" : link },
      );
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The advance could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Salary advance</DialogTitle>
            <DialogDescription>It is counted as a Payroll expense on the date given. Recover it on their payslips with “Salary advance recovered”: that lowers the net pay, so it is never counted twice.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="advance-person">Person</Label>
              <Select value={form.person_key || undefined} onValueChange={(value) => set("person_key", value)}>
                <SelectTrigger id="advance-person" className="h-11 md:h-10"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{people.map((item) => <SelectItem key={item.key} value={item.key}>{item.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="advance-date">Date given</Label>
                <Input id="advance-date" type="date" className="h-11 md:h-10" value={form.date} onChange={(event) => set("date", event.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="advance-amount">Amount{person ? ` (${person.currency})` : ""}</Label>
                <Input id="advance-amount" type="number" min="0" step="0.01" className="h-11 md:h-10" value={form.amount} onChange={(event) => set("amount", event.target.value)} />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="advance-note">Note</Label>
              <Input id="advance-note" maxLength={200} className="h-11 md:h-10" value={form.note} onChange={(event) => set("note", event.target.value)} />
            </div>
          </div>
          <ExpenseLinkChoice expenses={expenses} month={(form.date || "").slice(0, 7)} value={link} onChange={setLink} currency={person?.currency} what="this advance" name="advance-expense" />
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save advance"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
