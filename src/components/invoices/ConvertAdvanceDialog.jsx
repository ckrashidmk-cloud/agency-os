import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import { addDaysISO, currencyCode, currencyLabel, formatCurrency, todayISO } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { displayNumber, round2 } from "@/lib/invoices";
import { PAYMENT_METHODS } from "@/lib/payments";
import { convertAdvanceToPayment, unrecordedAdvance } from "@/lib/advanceConvert";

const blank = (invoice) => {
  const amount = unrecordedAdvance(invoice);
  const rate = Number(invoice?.exchange_rate) > 0 ? String(invoice.exchange_rate) : "";
  return {
    date: String(invoice?.sent_date || invoice?.issue_date || todayISO()).slice(0, 10),
    method: "",
    reference: "",
    rate,
    base: rate ? String(round2(amount * Number(rate))) : "",
  };
};

/**
 * Asks for the date and method of an advance deducted before payments existed,
 * then makes the revised invoice and the payment (see lib/advanceConvert).
 */
export default function ConvertAdvanceDialog({ open, onOpenChange, invoice, payments = [], invoicePrefix, receiptPrefix, onConverted }) {
  const [form, setForm] = useState(() => blank(invoice));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const currency = recordCurrency(invoice || {});
  const foreign = currency !== currencyCode();
  const amount = unrecordedAdvance(invoice);

  useEffect(() => {
    if (!open) return;
    setForm(blank(invoice));
    setError("");
  }, [open, invoice?.id]);

  const set = (key, value) => { setError(""); setForm((current) => ({ ...current, [key]: value })); };

  const convert = async () => {
    if (savingRef.current) return;
    if (!form.date) { setError("Enter the date the advance was received."); return; }
    if (!form.method) { setError("Choose how the advance was paid."); return; }
    if (foreign && !(Number(form.base) > 0) && !(Number(form.rate) > 0)) {
      setError(`Enter the amount received in ${currencyLabel(currencyCode())}, so it can be counted.`);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await convertAdvanceToPayment(invoice, { ...form, payments }, { invoicePrefix, receiptPrefix });
      onOpenChange(false);
      await onConverted?.(result);
    } catch (convertError) {
      console.error("Convert advance failed:", convertError);
      // Whatever was already made is reused on the next try, never made twice.
      setError(`${convertError?.message || "The advance could not be converted."} Nothing is made twice if you try again.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!invoice) return null;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Convert advance to a payment</DialogTitle>
          <DialogDescription>
            {formatCurrency(amount, currency)} was deducted on {displayNumber(invoice)}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2 text-sm">
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>A revised invoice is made with a new number, the same items and dates, and no advance deducted.</li>
            <li>The advance is recorded on it as an Advance payment, with a receipt.</li>
            <li>{displayNumber(invoice)} is cancelled with the reason “Replaced by” the new number.</li>
          </ul>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="advance-date">Date received *</Label>
              <Input id="advance-date" type="date" max={addDaysISO(todayISO(), 1)} value={form.date} onChange={(event) => set("date", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="advance-method">Method *</Label>
              <Select value={form.method} onValueChange={(value) => set("method", value)}>
                <SelectTrigger id="advance-method" aria-label="Method"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{PAYMENT_METHODS.map((method) => <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="advance-reference">Reference number</Label>
            <Input id="advance-reference" value={form.reference} maxLength={80} onChange={(event) => set("reference", event.target.value)} placeholder="UTR, cheque no." />
          </div>
          {foreign && (
            <ExchangeRateFields
              currency={currency}
              amount={amount}
              value={{ rate: form.rate, base: form.base }}
              onChange={({ rate, base }) => { setError(""); setForm((current) => ({ ...current, rate, base })); }}
              askReceived
              required
            />
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={convert} disabled={saving}>{saving ? "Converting…" : "Convert to payment"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
