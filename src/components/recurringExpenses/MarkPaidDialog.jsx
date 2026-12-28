import React, { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import { currencyLabel, formatCurrency, formatDate, todayISO } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { uploadPrivateFile } from "@/lib/fileStorage";
import { AlreadyPaidError, METHODS, expenseIdFor, linkExpense, linkableExpenses, markPaid } from "@/lib/recurringExpenses";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const NO_METHOD = "__no_method__";

/**
 * Mark one due date paid: makes ONE normal Expense with the real date, amount,
 * method and receipt, or links an expense already logged. A second one for the
 * same date is refused.
 * entry: { item, period }. onDone(result) runs after a change (or a refusal), to reload.
 */
export default function MarkPaidDialog({ open, onOpenChange, entry, expenses = [], userId = "", onDone }) {
  const { toast } = useToast();
  const item = entry?.item;
  const [mode, setMode] = useState("new");
  const [form, setForm] = useState({ date: todayISO(), amount: "", rate: "", base: "", method: "", file: null, linkId: "" });
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  // Filled when it opens or another due date is chosen, never while typing.
  useFillOnOpen(open && Boolean(item), entry?.key || "", () => {
    setMode("new");
    setForm({
      date: todayISO(),
      amount: item.amount ?? "",
      rate: item.exchange_rate ? String(item.exchange_rate) : "",
      base: "",
      method: item.payment_method || "",
      file: null,
      linkId: "",
    });
  });

  if (!item) return null;
  const currency = item.currency || recordCurrency({});
  const choices = linkableExpenses(expenses, entry.period);
  const amountOk = form.amount !== "" && Number(form.amount) > 0;
  const ready = mode === "new" ? amountOk && /^\d{4}-\d{2}-\d{2}$/.test(form.date) : Boolean(form.linkId);

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    try {
      if (mode === "link") {
        const expense = choices.find((choice) => choice.id === form.linkId);
        await linkExpense(item, entry.period, expense);
        toast({ title: "Linked", description: `${item.name} for ${formatDate(entry.period)} is paid by the expense you picked.` });
      } else {
        let receipt = "";
        if (form.file) receipt = (await uploadPrivateFile(form.file, { entity: "Expense", recordId: expenseIdFor(item, entry.period) })).file_url;
        await markPaid(item, entry.period, { date: form.date, amount: form.amount, currency, rate: form.rate, method: form.method, receipt, userId });
        toast({ title: "Marked paid", description: `${item.name}: ${formatCurrency(form.amount, currency)} on ${formatDate(form.date)}. It is now in Expenses.` });
      }
      onOpenChange(false);
      await onDone?.();
    } catch (error) {
      if (error instanceof AlreadyPaidError) {
        const first = error.expense;
        toast({
          title: "Already paid for this date",
          description: first ? `${formatCurrency(first.amount, recordCurrency(first))} on ${formatDate(first.date_incurred)} was already recorded. Nothing new was added.` : "Nothing new was added.",
          variant: "destructive",
        });
        onOpenChange(false);
        await onDone?.();
      } else {
        console.error("Mark paid error:", error);
        toast({ title: "Could not mark it paid", description: error?.message || "Please try again.", variant: "destructive" });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Mark paid: {item.name}</DialogTitle>
          <DialogDescription>Due {formatDate(entry.period)}. This adds one expense, which then counts in Financials and Reports.</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">How to record it</legend>
          <label className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
            <input type="radio" name="paid-mode" checked={mode === "new"} onChange={() => setMode("new")} /> Add the payment
          </label>
          <label className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
            <input type="radio" name="paid-mode" checked={mode === "link"} onChange={() => setMode("link")} /> I already logged it
          </label>
        </fieldset>
        {mode === "new" ? (
          <div className="grid gap-4 py-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label htmlFor="paid-date">Date paid *</Label><Input id="paid-date" type="date" value={form.date} onChange={(event) => set("date", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label htmlFor="paid-amount">Amount paid ({currencyLabel(currency)}) *</Label><Input id="paid-amount" type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => set("amount", event.target.value)} /></div>
            </div>
            {item.amount_type === "estimate" && <p className="-mt-2 text-xs text-muted-foreground">The amount changes each time. Enter what you actually paid.</p>}
            <ExchangeRateFields currency={currency} amount={form.amount} value={{ rate: form.rate, base: form.base }} onChange={(next) => setForm((current) => ({ ...current, rate: next.rate, base: next.base }))} />
            <div className="grid gap-1.5"><Label>Paid by</Label>
              <Select value={form.method || NO_METHOD} onValueChange={(value) => set("method", value === NO_METHOD ? "" : value)}>
                <SelectTrigger aria-label="Paid by"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_METHOD}>Not set</SelectItem>
                  {METHODS.map((method) => <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="paid-receipt">Receipt (optional)</Label>
              <Input id="paid-receipt" type="file" accept="image/*,application/pdf" onChange={(event) => set("file", event.target.files?.[0] || null)} />
            </div>
          </div>
        ) : (
          <div className="grid gap-2 py-2">
            {choices.length ? (
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm text-muted-foreground">Expenses logged within 45 days of the due date that are not linked yet:</legend>
                {choices.slice(0, 20).map((expense) => (
                  <label key={expense.id} className="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2 text-sm">
                    <input type="radio" name="paid-link" checked={form.linkId === expense.id} onChange={() => set("linkId", expense.id)} />
                    <span className="min-w-0 flex-1 break-words">{expense.description || "Expense"}{expense.vendor ? ` · ${expense.vendor}` : ""}</span>
                    <span className="shrink-0 text-right">{formatCurrency(expense.amount, recordCurrency(expense))}<span className="block text-xs text-muted-foreground">{formatDate(expense.date_incurred)}</span></span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="text-sm text-muted-foreground">No unlinked expenses near {formatDate(entry.period)}. Choose "Add the payment" instead.</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!ready || saving}>{saving ? "Saving…" : mode === "link" ? "Link this expense" : "Mark paid"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
