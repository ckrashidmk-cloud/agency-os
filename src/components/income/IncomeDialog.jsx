import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { currencyCode, currencyLabel, formatCurrency } from "@/lib/format";
import { currencyForClient, exchangeFields, recordCurrency } from "@/lib/money";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import { canTakePayments } from "@/lib/payments";
import { INCOME_SOURCES, localDateString, maxIncomeDate, validateIncome } from "@/lib/income";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const NO_CLIENT = "__no_client__";
const NO_INVOICE = "__no_invoice__";

const emptyForm = () => ({
  amount: "",
  date_received: localDateString(),
  client_id: "",
  source: "other",
  invoice_id: "",
  note: "",
  currency: currencyCode(),
  rate: "",
  base: "",
});

export default function IncomeDialog({ open, onOpenChange, income, clients = [], invoices = [], onSave }) {
  const { toast } = useToast();
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key, value) => {
    setError("");
    setForm((current) => ({ ...current, [key]: value }));
  };

  // Filled when it opens or another entry is chosen, never while typing.
  useFillOnOpen(open, income?.id || "", () => {
    setForm(income ? {
      amount: income.amount ?? "",
      date_received: income.date_received || localDateString(),
      client_id: income.client_id || "",
      source: income.source || "other",
      invoice_id: income.invoice_id || "",
      note: income.note || "",
      // Older entries have no currency: they stay in the workspace currency and are not rewritten.
      currency: income.currency || "",
      rate: income.exchange_rate ? String(income.exchange_rate) : "",
      base: income.base_amount ? String(income.base_amount) : "",
    } : emptyForm());
    setError("");
  });

  // A saved entry keeps its currency. A new one follows its linked invoice, else its client.
  const isSaved = Boolean(income?.id);
  const currency = form.currency || currencyCode();
  const currencyFor = (clientId, invoiceId) => {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (invoice) return recordCurrency(invoice);
    return currencyForClient(clients.find((client) => client.id === clientId));
  };
  const chooseClient = (value) => {
    const clientId = value === NO_CLIENT ? "" : value;
    setError("");
    setForm((current) => ({ ...current, client_id: clientId, currency: isSaved ? current.currency : currencyFor(clientId, current.invoice_id) }));
  };

  // Payments go only on sent invoices (not drafts, proformas or cancelled ones); the
  // database refuses one above the balance.
  const clientInvoices = invoices.filter((invoice) => (canTakePayments(invoice) || invoice.id === income?.invoice_id) && (!form.client_id || invoice.client_id === form.client_id));

  const chooseInvoice = (value) => {
    const invoiceId = value === NO_INVOICE ? "" : value;
    const invoice = invoices.find((item) => item.id === invoiceId);
    setError("");
    setForm((current) => {
      const clientId = invoice?.client_id || current.client_id;
      return { ...current, invoice_id: invoiceId, client_id: clientId, currency: isSaved ? current.currency : currencyFor(clientId, invoiceId) };
    });
  };

  const handleSave = async () => {
    if (saving) return;
    const message = validateIncome(form);
    if (message) {
      setError(message);
      return;
    }
    setSaving(true);
    try {
      await onSave({
        amount: Number(form.amount),
        date_received: form.date_received,
        client_id: form.client_id || null,
        source: form.source,
        invoice_id: form.source === "invoice_payment" ? form.invoice_id || null : null,
        note: form.note.trim(),
        ...(form.currency ? { currency: form.currency } : {}),
        // "Amount received in ₹" is the base amount; the rate is worked out from it.
        ...(currency !== currencyCode() || income?.exchange_rate || income?.base_amount
          ? exchangeFields({ currency, amount: form.amount, rate: form.rate, base: form.base })
          : {}),
      });
      onOpenChange(false);
    } catch (saveError) {
      console.error("Income save error:", saveError);
      toast({ title: "Could not save income", description: saveError.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{income ? "Edit Income" : "Log Income"}</DialogTitle></DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="income-amount">Amount ({currencyLabel(currency)}) *</Label><Input id="income-amount" type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => set("amount", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="income-date">Date received *</Label><Input id="income-date" type="date" max={maxIncomeDate()} value={form.date_received} onChange={(event) => set("date_received", event.target.value)} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label>Source *</Label>
              <Select value={form.source} onValueChange={(value) => set("source", value)}>
                <SelectTrigger aria-label="Source"><SelectValue /></SelectTrigger>
                <SelectContent>{INCOME_SOURCES.map((source) => <SelectItem key={source.value} value={source.value}>{source.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5"><Label>Client</Label>
              <Select value={form.client_id || NO_CLIENT} onValueChange={chooseClient}>
                <SelectTrigger aria-label="Client"><SelectValue placeholder="No client" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CLIENT}>No client</SelectItem>
                  {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name || client.email || "Unnamed client"}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {form.source === "invoice_payment" && (
            <div className="grid gap-1.5"><Label>Linked invoice</Label>
              <Select value={form.invoice_id || NO_INVOICE} onValueChange={chooseInvoice}>
                <SelectTrigger aria-label="Linked invoice"><SelectValue placeholder="No linked invoice" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_INVOICE}>No linked invoice</SelectItem>
                  {clientInvoices.map((invoice) => <SelectItem key={invoice.id} value={invoice.id}>{invoice.invoice_number || "Draft invoice"}{invoice.invoice_type === "proforma" ? " (proforma)" : ""} · {formatCurrency(invoice.balance_due ?? invoice.total_amount, recordCurrency(invoice))}{invoice.status === "paid" ? " · paid" : ""}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">A linked invoice is counted through this entry only, never twice.</p>
            </div>
          )}
          {currency !== currencyCode() && (
            <p className="text-xs text-muted-foreground">
              Currency: <strong>{currency}</strong>{isSaved ? " (kept from when this entry was logged)" : form.invoice_id ? " (from the linked invoice)" : " (from the client)"}
            </p>
          )}
          <ExchangeRateFields
            currency={currency}
            amount={form.amount}
            value={{ rate: form.rate, base: form.base }}
            onChange={({ rate, base }) => { setError(""); setForm((current) => ({ ...current, rate, base })); }}
            askReceived
          />
          <div className="grid gap-1.5"><Label htmlFor="income-note">Note</Label><Textarea id="income-note" value={form.note} onChange={(event) => set("note", event.target.value)} rows={2} maxLength={1000} /></div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving…" : income ? "Save Changes" : "Log Income"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
