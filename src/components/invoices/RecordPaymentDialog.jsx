import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import { db } from "@/lib/dataClient";
import { addDaysISO, currencyCode, currencyLabel, formatCurrency, todayISO } from "@/lib/format";
import { exchangeFields, recordCurrency } from "@/lib/money";
import { displayNumber, round2 } from "@/lib/invoices";
import {
  DEFAULT_RECEIPT_PREFIX, PAYMENT_METHODS, PAYMENT_TYPES, ReceiptNumberingNotReadyError,
  invoicePaymentState, nextReceiptNumber, paymentProblem, suggestedType,
} from "@/lib/payments";

const isDuplicate = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");

const formFor = (invoice, state, payment, final) => {
  if (payment) {
    return {
      amount: String(payment.amount ?? ""),
      tds: payment.tds_amount ? String(payment.tds_amount) : "",
      date: payment.date_received || todayISO(),
      type: payment.payment_type || "part",
      method: payment.method || "",
      reference: payment.reference || "",
      note: payment.note || "",
      rate: payment.exchange_rate ? String(payment.exchange_rate) : "",
      base: payment.base_amount ? String(payment.base_amount) : "",
    };
  }
  const amount = state.balance;
  return {
    amount: amount > 0 ? String(amount) : "",
    tds: "",
    date: todayISO(),
    type: final ? "final" : suggestedType(amount, state),
    method: "",
    reference: "",
    note: "",
    rate: invoice?.exchange_rate ? String(invoice.exchange_rate) : "",
    base: invoice?.exchange_rate && amount > 0 ? String(round2(amount * Number(invoice.exchange_rate))) : "",
  };
};

/**
 * Record (or edit) one payment on an invoice. A payment is an Income record
 * linked by invoice_id. `final` ("Mark paid") starts at the remaining balance as
 * a Final payment. The form has its own record id, so a second save of the same
 * payment can never make a second record.
 */
export default function RecordPaymentDialog({ open, onOpenChange, invoice, incomeEntries = [], payment = null, final = false, onSaved }) {
  const currency = recordCurrency(invoice || {});
  const foreign = currency !== currencyCode();
  const state = invoicePaymentState(invoice, incomeEntries);
  const [form, setForm] = useState(() => formFor(invoice, state, payment, final));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const recordId = useRef("");
  const receiptNumber = useRef("");
  const savingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setForm(formFor(invoice, invoicePaymentState(invoice, incomeEntries), payment, final));
    setError("");
    recordId.current = payment?.id || crypto.randomUUID();
    receiptNumber.current = payment?.receipt_number || "";
    // Reset only when the dialog opens for a payment, not on every list refresh.
  }, [open, payment?.id, invoice?.id, final]);

  const set = (key, value) => { setError(""); setForm((current) => ({ ...current, [key]: value })); };
  const money = (value) => formatCurrency(value, currency);
  const room = round2(state.balance + (payment ? round2((Number(payment.amount) || 0) + (Number(payment.tds_amount) || 0)) : 0));

  const save = async () => {
    if (savingRef.current) return;
    const problem = paymentProblem({ amount: form.amount, tds_amount: form.tds, date_received: form.date }, state, { existing: payment, money });
    if (problem) { setError(problem); return; }
    if (!form.method) { setError("Choose how it was paid."); return; }
    if (foreign && !(Number(form.base) > 0) && !(Number(form.rate) > 0)) {
      setError(`Enter the amount received in ${currencyLabel(currencyCode())}, so it can be counted.`);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    const data = {
      invoice_id: invoice.id,
      client_id: invoice.client_id || null,
      source: form.type === "advance" ? "advance" : "invoice_payment",
      amount: round2(Number(form.amount) || 0),
      tds_amount: form.tds === "" ? 0 : round2(Number(form.tds) || 0),
      date_received: form.date,
      payment_type: form.type,
      method: form.method,
      reference: form.reference.trim(),
      note: form.note.trim(),
      currency,
      ...(foreign ? exchangeFields({ currency, amount: form.amount, rate: form.rate, base: form.base }) : {}),
    };
    try {
      let saved;
      if (payment?.id) {
        saved = await db.entities.Income.update(payment.id, data);
      } else {
        if (!receiptNumber.current) {
          try {
            receiptNumber.current = await nextReceiptNumber({ prefix: window.__AGENCY_OS_SETTINGS__?.receipt_prefix || DEFAULT_RECEIPT_PREFIX, paymentDate: form.date });
          } catch (numberError) {
            // Before the payments migration runs, the payment is saved without a number;
            // it gets one when its receipt is first downloaded.
            if (!(numberError instanceof ReceiptNumberingNotReadyError)) throw numberError;
          }
        }
        try {
          saved = await db.entities.Income.create({ ...data, id: recordId.current, ...(receiptNumber.current ? { receipt_number: receiptNumber.current } : {}) });
        } catch (createError) {
          if (!isDuplicate(createError)) throw createError;
          // Already saved (a retry after a lost reply): use that record, never a second one.
          saved = await db.entities.Income.get(recordId.current);
          if (!saved) {
            // The receipt number was taken by someone else: take another once.
            receiptNumber.current = await nextReceiptNumber({ prefix: window.__AGENCY_OS_SETTINGS__?.receipt_prefix || DEFAULT_RECEIPT_PREFIX, paymentDate: form.date });
            saved = await db.entities.Income.create({ ...data, id: recordId.current, receipt_number: receiptNumber.current });
          }
        }
      }
      onOpenChange(false);
      await onSaved?.(saved);
    } catch (saveError) {
      console.error("Payment save error:", saveError);
      // The database refuses a payment above the balance; its message says by how much.
      setError(saveError?.message || "The payment could not be saved. Please try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!invoice) return null;
  const title = payment ? "Edit payment" : final ? "Record final payment" : "Record payment";
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {displayNumber(invoice)} · balance {money(room)}{payment ? " before this payment" : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="payment-amount">Amount received ({currencyLabel(currency)}) *</Label>
              <Input id="payment-amount" type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={(event) => set("amount", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="payment-date">Payment date *</Label>
              <Input id="payment-date" type="date" max={addDaysISO(todayISO(), 1)} value={form.date} onChange={(event) => set("date", event.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="payment-type">Type</Label>
              <Select value={form.type} onValueChange={(value) => set("type", value)}>
                <SelectTrigger id="payment-type" aria-label="Type"><SelectValue /></SelectTrigger>
                <SelectContent>{PAYMENT_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="payment-method">Method *</Label>
              <Select value={form.method} onValueChange={(value) => set("method", value)}>
                <SelectTrigger id="payment-method" aria-label="Method"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{PAYMENT_METHODS.map((method) => <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="payment-reference">Reference number</Label>
              <Input id="payment-reference" value={form.reference} maxLength={80} onChange={(event) => set("reference", event.target.value)} placeholder="UTR, cheque no." />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="payment-tds">TDS deducted by client</Label>
              <Input id="payment-tds" type="number" inputMode="decimal" min="0" step="0.01" value={form.tds} onChange={(event) => set("tds", event.target.value)} placeholder="0" />
            </div>
          </div>
          {Number(form.tds) > 0 && (
            <p className="text-xs text-muted-foreground">TDS reduces the balance but is shown apart from cash received.</p>
          )}
          <ExchangeRateFields
            currency={currency}
            amount={form.amount}
            value={{ rate: form.rate, base: form.base }}
            onChange={({ rate, base }) => { setError(""); setForm((current) => ({ ...current, rate, base })); }}
            askReceived
            required
          />
          <div className="grid gap-1.5">
            <Label htmlFor="payment-note">Note</Label>
            <Textarea id="payment-note" rows={2} maxLength={1000} value={form.note} onChange={(event) => set("note", event.target.value)} />
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : payment ? "Save payment" : "Record payment"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
