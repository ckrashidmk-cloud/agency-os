import React, { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/use-toast";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import { currencyCode, currencyLabel, currencyOptionLabel, todayISO } from "@/lib/format";
import { DEFAULT_EXPENSE_CATEGORIES, formatExpenseCategory } from "@/lib/expenseCategories";
import { useSharedList } from "@/lib/sharedLists";
import { AMOUNT_TYPES, CURRENCIES, EXPENSE_REPEATS, METHODS, PAYROLL, itemProblem } from "@/lib/recurringExpenses";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const NO_METHOD = "__no_method__";

const blank = () => ({
  name: "", paid_to: "", category: "other", amount: "", currency: currencyCode(), exchange_rate: "",
  amount_type: "fixed", repeat: "monthly", first_due_date: todayISO(), end_date: "",
  payment_method: "", auto_paid: false, notes: "",
});

const formFrom = (source) => ({
  ...blank(),
  ...Object.fromEntries(Object.entries(source || {}).filter(([key]) => key in blank())),
  amount: source?.amount ?? "",
  exchange_rate: source?.exchange_rate ? String(source.exchange_rate) : "",
  end_date: source?.end_date || "",
  auto_paid: Boolean(source?.auto_paid),
});

/**
 * Add or edit a recurring expense. `item` is the saved one (edit), `initial`
 * the fields to start from (Make recurring). Payroll is never offered.
 */
export default function RecurringExpenseDialog({ open, onOpenChange, item = null, initial = null, onSave }) {
  const { toast } = useToast();
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  // Filled when it opens or another item is chosen, never while typing.
  useFillOnOpen(open, item?.id || (initial ? `copy:${initial.name}` : ""), () => setForm(formFrom(item || initial)));

  const sharedCategories = useSharedList("expense_categories").items;
  const categories = useMemo(() => {
    const list = DEFAULT_EXPENSE_CATEGORIES.filter((category) => category.value !== PAYROLL);
    for (const value of [...sharedCategories, form.category]) {
      if (value && value !== PAYROLL && !list.some((category) => category.value === value)) list.push({ value, label: formatExpenseCategory(value) });
    }
    return list;
  }, [sharedCategories, form.category]);

  const problem = itemProblem(form);
  const rateValue = { rate: form.exchange_rate, base: "" };

  const save = async () => {
    if (problem || saving) return;
    setSaving(true);
    try {
      await onSave(form);
      onOpenChange(false);
    } catch (error) {
      console.error("Recurring expense save error:", error);
      toast({ title: "Could not save", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{item ? "Edit recurring expense" : "Add a recurring expense"}</DialogTitle>
          <DialogDescription>
            {item ? "A new amount is used for unpaid and future dates only. Expenses already paid stay as they are." : "A bill you pay again and again, like rent or software. Nothing counts as spent until you mark it paid."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5"><Label htmlFor="re-name">Name *</Label><Input id="re-name" value={form.name} onChange={(event) => set("name", event.target.value)} placeholder="Office rent" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="re-paid-to">Paid to</Label><Input id="re-paid-to" value={form.paid_to} onChange={(event) => set("paid_to", event.target.value)} placeholder="Landlord" /></div>
            <div className="grid gap-1.5"><Label>Category</Label>
              <Select value={form.category} onValueChange={(value) => set("category", value)}>
                <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
                <SelectContent>{categories.map((category) => <SelectItem key={category.value} value={category.value}>{category.label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Salaries come from Payroll, so Payroll is not listed.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="re-amount">Amount ({currencyLabel(form.currency)}) *</Label><Input id="re-amount" type="number" min="0" step="0.01" value={form.amount} onChange={(event) => set("amount", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label>Currency</Label>
              <Select value={form.currency} onValueChange={(value) => set("currency", value)}>
                <SelectTrigger aria-label="Currency"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([currencyCode(), ...CURRENCIES, form.currency])].map((code) => <SelectItem key={code} value={code}>{currencyOptionLabel(code)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <ExchangeRateFields currency={form.currency} amount={form.amount} value={rateValue} onChange={(next) => set("exchange_rate", next.rate)} />
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Is the amount the same every time?</legend>
            <div className="flex flex-wrap gap-2">
              {AMOUNT_TYPES.map((type) => (
                <label key={type.value} className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
                  <input type="radio" name="re-amount-type" checked={form.amount_type === type.value} onChange={() => set("amount_type", type.value)} />
                  {type.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label>Repeats</Label>
              <Select value={form.repeat} onValueChange={(value) => set("repeat", value)}>
                <SelectTrigger aria-label="Repeats"><SelectValue /></SelectTrigger>
                <SelectContent>{EXPENSE_REPEATS.map((repeat) => <SelectItem key={repeat.value} value={repeat.value}>{repeat.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="re-first">First due date *</Label><Input id="re-first" type="date" value={form.first_due_date} onChange={(event) => set("first_due_date", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="re-end">Ends on</Label><Input id="re-end" type="date" value={form.end_date} onChange={(event) => set("end_date", event.target.value)} /></div>
          </div>
          {Number(String(form.first_due_date).slice(8, 10)) >= 29 && (
            <p className="-mt-2 text-xs text-muted-foreground">In months without day {Number(form.first_due_date.slice(8, 10))}, it is due on the month's last day.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label>Usually paid by</Label>
              <Select value={form.payment_method || NO_METHOD} onValueChange={(value) => set("payment_method", value === NO_METHOD ? "" : value)}>
                <SelectTrigger aria-label="Usually paid by"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_METHOD}>Not set</SelectItem>
                  {METHODS.map((method) => <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
              <Label htmlFor="re-auto" className="leading-snug">Paid automatically<span className="block text-xs font-normal text-muted-foreground">You still confirm each payment with one tap.</span></Label>
              <Switch id="re-auto" checked={form.auto_paid} onCheckedChange={(value) => set("auto_paid", value)} />
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="re-notes">Notes</Label><Textarea id="re-notes" rows={2} value={form.notes} onChange={(event) => set("notes", event.target.value)} /></div>
          {problem && form.name && <p role="status" className="text-sm text-amber-800 dark:text-amber-300">{problem}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || Boolean(problem)}>{saving ? "Saving…" : item ? "Save changes" : "Add"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
