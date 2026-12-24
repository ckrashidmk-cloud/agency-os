import React from "react";
import { Button } from "@/components/ui/button";
import { FileDown, Pencil, Plus, Trash2 } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/format";
import { paymentMethodLabel, paymentTypeLabel } from "@/lib/payments";

/**
 * Total, Received, TDS and Balance for an invoice, and its payments with Edit,
 * Delete and Receipt. `state` is invoicePaymentState().
 */
export default function InvoicePayments({ state, currency, canRecord, busy = "", onRecord, onEdit, onDelete, onReceipt }) {
  const money = (value) => formatCurrency(value, currency);
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div className="rounded-lg border p-2"><dt className="text-xs text-muted-foreground">Total</dt><dd className="font-semibold">{money(state.payable)}</dd></div>
        <div className="rounded-lg border p-2"><dt className="text-xs text-muted-foreground">Received</dt><dd className="font-semibold">{money(state.received)}</dd></div>
        {state.tds > 0 && <div className="rounded-lg border p-2"><dt className="text-xs text-muted-foreground">TDS deducted</dt><dd className="font-semibold">{money(state.tds)}</dd></div>}
        <div className="rounded-lg border p-2"><dt className="text-xs text-muted-foreground">Balance</dt><dd className="font-semibold">{money(state.balance)}</dd></div>
      </dl>

      {state.nextPart && state.balance > 0 && (
        <p className="text-sm text-muted-foreground">
          Next due: {state.nextPart.label}, {money(Math.min(state.balance, Math.max(0, state.nextPart.cumulative - state.credited)))}
          {state.nextPart.due_date ? ` by ${formatDate(state.nextPart.due_date)}` : ""}
        </p>
      )}
      {state.legacyPaid && <p className="text-sm text-muted-foreground">Marked paid before payments were recorded, so it counts in full.</p>}
      {state.checkPayments && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          Check payments: this invoice was marked paid, but its recorded payments come to {money(state.credited)} of {money(state.payable)}. It has not been changed.
        </p>
      )}

      {state.payments.length > 0 ? (
        <ul className="divide-y rounded-lg border text-sm" aria-label="Payments">
          {state.payments.map((payment) => {
            const what = `${paymentTypeLabel(payment.payment_type)} payment of ${money(payment.amount)} on ${formatDate(payment.date_received)}`;
            return (
              <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-medium">{money(payment.amount)}</span>
                  <span className="text-muted-foreground"> · {formatDate(payment.date_received)} · {paymentTypeLabel(payment.payment_type)}{payment.method ? ` · ${paymentMethodLabel(payment.method)}` : ""}</span>
                  {Number(payment.tds_amount) > 0 && <span className="block text-xs text-muted-foreground">TDS {money(payment.tds_amount)}</span>}
                  {(payment.reference || payment.receipt_number) && (
                    <span className="block text-xs text-muted-foreground">{[payment.receipt_number, payment.reference && `Ref ${payment.reference}`].filter(Boolean).join(" · ")}</span>
                  )}
                </span>
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onReceipt(payment)} disabled={Boolean(busy)} aria-label={`Download receipt for ${what}`}><FileDown className="mr-1 h-4 w-4" aria-hidden="true" />Receipt</Button>
                  <Button size="sm" variant="ghost" onClick={() => onEdit(payment)} disabled={Boolean(busy)} aria-label={`Edit ${what}`}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => onDelete(payment)} disabled={Boolean(busy)} aria-label={`Delete ${what}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        !state.legacyPaid && <p className="text-sm text-muted-foreground">No payments recorded yet.</p>
      )}

      {canRecord && state.balance > 0 && (
        <Button variant="outline" onClick={onRecord} disabled={Boolean(busy)}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Record payment</Button>
      )}
    </div>
  );
}
