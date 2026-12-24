import React, { useState } from "react";
import { db } from "@/lib/dataClient";
import { confirmAction } from "@/components/ConfirmDialog";
import { useToast } from "@/components/ui/use-toast";
import RecordPaymentDialog from "@/components/invoices/RecordPaymentDialog";
import { formatCurrency, formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { displayNumber } from "@/lib/invoices";
import {
  DEFAULT_RECEIPT_PREFIX, ReceiptNumberingNotReadyError, invoicePaymentState, nextReceiptNumber, paymentTypeLabel,
} from "@/lib/payments";
import { noticeStaleBuild } from "@/lib/staleBuild";

/**
 * Record, edit and delete payments and download receipts, for the invoice page
 * and the list. `incomeEntries` are the payments loaded so far; `onChanged`
 * reloads after a change. Render `dialog` once.
 */
export function usePaymentActions({ incomeEntries = [], clientFor = () => null, onChanged }) {
  const { toast } = useToast();
  const [target, setTarget] = useState(null); // { invoice, payment, final }
  const [busy, setBusy] = useState("");

  const record = (invoice, { final = false } = {}) => setTarget({ invoice, payment: null, final });
  const edit = (invoice, payment) => setTarget({ invoice, payment, final: false });

  const remove = async (invoice, payment) => {
    const money = formatCurrency(payment.amount, recordCurrency(invoice));
    if (!(await confirmAction({
      title: `Delete the ${paymentTypeLabel(payment.payment_type).toLowerCase()} payment of ${money}?`,
      description: `Received on ${formatDate(payment.date_received)} for ${displayNumber(invoice)}. The balance goes back up by ${formatCurrency(Number(payment.amount || 0) + Number(payment.tds_amount || 0), recordCurrency(invoice))}${payment.receipt_number ? `, and receipt ${payment.receipt_number} is no longer valid` : ""}.`,
      confirmLabel: "Delete payment",
      destructive: true,
    }))) return;
    setBusy(`delete:${payment.id}`);
    try {
      await db.entities.Income.delete(payment.id);
      toast({ title: "Payment deleted", description: displayNumber(invoice) });
      await onChanged?.();
    } catch (error) {
      toast({ title: "Could not delete the payment", description: error?.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const receipt = async (invoice, payment) => {
    setBusy(`receipt:${payment.id}`);
    try {
      let saved = payment;
      // Payments recorded before receipt numbers existed get one now.
      if (!payment.receipt_number) {
        try {
          const number = await nextReceiptNumber({ prefix: window.__AGENCY_OS_SETTINGS__?.receipt_prefix || DEFAULT_RECEIPT_PREFIX, paymentDate: payment.date_received });
          saved = await db.entities.Income.update(payment.id, { receipt_number: number });
        } catch (error) {
          if (!(error instanceof ReceiptNumberingNotReadyError)) throw error;
          toast({ title: "Receipt not numbered", description: error.message });
        }
      }
      const entries = incomeEntries.map((entry) => (entry.id === saved.id ? saved : entry));
      const state = invoicePaymentState(invoice, entries);
      const [{ buildReceiptPdf }, { loadLogo }, { agencyDetails }] = await Promise.all([
        import("@/lib/receiptPdf"), import("@/lib/pdfAssets"), import("@/lib/invoiceDocument"),
      ]);
      const agency = agencyDetails();
      const logo = await loadLogo(agency.logoUrl);
      buildReceiptPdf(saved, invoice, state, { client: clientFor(invoice), agency, logo })
        .save(`${(saved.receipt_number || "receipt").replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`);
      if (saved !== payment) await onChanged?.();
    } catch (error) {
      console.error("Receipt PDF failed:", error);
      if (noticeStaleBuild(error)) return;
      toast({ title: "Could not make the receipt", description: error?.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const dialog = (
    <RecordPaymentDialog
      open={Boolean(target)}
      onOpenChange={(open) => { if (!open) setTarget(null); }}
      invoice={target?.invoice}
      incomeEntries={incomeEntries}
      payment={target?.payment}
      final={target?.final}
      onSaved={async (saved) => {
        toast({ title: target?.payment ? "Payment saved" : "Payment recorded", description: saved?.receipt_number || displayNumber(target?.invoice) });
        await onChanged?.();
      }}
    />
  );

  return { record, edit, remove, receipt, busy, dialog };
}
