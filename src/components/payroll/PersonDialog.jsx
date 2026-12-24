import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currencyCode } from "@/lib/format";
import { PAYMENT_METHODS } from "@/lib/payroll";

const CURRENCIES = ["INR", "AED", "USD", "EUR", "GBP"];

/**
 * Salary setup for one person. Staff with a login keep these on their own
 * record (the same fields as Staff); people without one are PayrollPerson records.
 */
export default function PersonDialog({ person, open, onOpenChange, onSave }) {
  const withoutLogin = !person || person.kind === "person";
  const [form, setForm] = useState({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setForm({
      full_name: person?.name || "",
      monthly_salary: person?.monthly_salary ? String(person.monthly_salary) : "",
      currency: person?.currency || currencyCode(),
      joining_date: person?.joining_date || "",
      payment_method: person?.payment_method || "",
      active: person ? person.active : true,
      notes: person?.notes || "",
    });
    setError("");
  }, [open, person?.key]);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    const salary = form.monthly_salary === "" ? 0 : Number(form.monthly_salary);
    if (withoutLogin && !String(form.full_name || "").trim()) { setError("Enter their name."); return; }
    if (!Number.isFinite(salary) || salary < 0) { setError("Enter a monthly salary of 0 or more."); return; }
    setSaving(true);
    setError("");
    try {
      await onSave({
        ...(withoutLogin ? { full_name: form.full_name.trim(), active: Boolean(form.active), notes: String(form.notes || "").trim() } : {}),
        monthly_salary: salary,
        currency: form.currency,
        joining_date: form.joining_date || "",
        payment_method: form.payment_method || "",
      });
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "Could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{person ? `Salary setup: ${person.name}` : "Add a person without a login"}</DialogTitle>
            <DialogDescription>
              {withoutLogin ? "For team members who do not use the app. Only admins can see this." : "Saved on their staff record, the same fields as on Staff. Only admins can change them."}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {withoutLogin && (
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="person-name">Name</Label>
                <Input id="person-name" maxLength={120} className="h-11 md:h-10" value={form.full_name || ""} onChange={(event) => set("full_name", event.target.value)} />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="person-salary">Monthly salary</Label>
              <Input id="person-salary" type="number" min="0" step="0.01" className="h-11 md:h-10" value={form.monthly_salary || ""} onChange={(event) => set("monthly_salary", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="person-currency">Currency</Label>
              <Select value={form.currency || currencyCode()} onValueChange={(value) => set("currency", value)}>
                <SelectTrigger id="person-currency" className="h-11 md:h-10"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([...CURRENCIES, form.currency || currencyCode()])].map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="person-joining">Joining date</Label>
              <Input id="person-joining" type="date" className="h-11 md:h-10" value={form.joining_date || ""} onChange={(event) => set("joining_date", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="person-method">Payment method</Label>
              <Select value={form.payment_method || undefined} onValueChange={(value) => set("payment_method", value)}>
                <SelectTrigger id="person-method" className="h-11 md:h-10"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{PAYMENT_METHODS.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {withoutLogin && (
              <>
                <div className="flex min-h-11 items-center gap-2 sm:col-span-2">
                  <Switch id="person-active" checked={Boolean(form.active)} onCheckedChange={(value) => set("active", value)} />
                  <Label htmlFor="person-active">Active: include in monthly payroll</Label>
                </div>
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor="person-notes">Notes</Label>
                  <Textarea id="person-notes" rows={2} maxLength={500} value={form.notes || ""} onChange={(event) => set("notes", event.target.value)} />
                </div>
              </>
            )}
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
