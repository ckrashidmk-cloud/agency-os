import { db } from "@/lib/dataClient";
import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Ban, CheckCircle2, Clock, Copy, CreditCard, Eye, FileDown, FilePlus2, IndianRupee, MessageCircle, Pencil, Plus, Printer, Receipt, ReceiptText, Send, Star, Trash2, Wallet } from "lucide-react";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { incomeItems, missingRateNotices, recordCurrency, sumInvoices, sumOpenBalances } from "@/lib/money";
import { invoicePaymentState, paymentsDue, paymentsFor } from "@/lib/payments";
import { usePaymentActions } from "@/components/invoices/usePaymentActions";
import { compareInvoicesForList, countsInTotals, displayNumber, isProforma, isRealInvoice, round2, storedTotals, templateFields } from "@/lib/invoices";
import MissingRateNotice from "@/components/MissingRateNotice";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { isRecurringDraft } from "@/lib/recurring";
import RowActions, { rowOpener, useIsPhone } from "@/components/RowActions";
import { downloadInvoicePdf, printInvoicePdf } from "@/components/invoices/invoicePdfActions";
import { canDeleteInvoice, canRecordPayment, canReviseOrCancel, deleteDraftConfirmation, deleteDraftInvoice, invoiceWhatsappMessage } from "@/lib/invoiceActions";

const STATUS_LABELS = { part_paid: "Part paid" };

export default function Invoices() {
  const lookups = useLookups();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const [records, setRecords] = useState([]);
  const [incomeEntries, setIncomeEntries] = useState([]);
  const [incomeLoaded, setIncomeLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [loadFailures, setLoadFailures] = useState([]);
  const [paying, setPaying] = useState(null);
  const [busy, setBusy] = useState("");
  const { toast } = useToast();
  // ?missing_rate=1 (from the totals notices) lists only invoices left out of totals.
  const [searchParams, setSearchParams] = useSearchParams();
  const missingOnly = searchParams.get("missing_rate") === "1";
  // ?filter=check_payments | payments_due (from Dashboard "Needs attention").
  const filter = searchParams.get("filter") || "";
  const setParam = (key, value) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });
  const showMissingOnly = (on) => setParam("missing_rate", on ? "1" : "");

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        invoices: { label: "Invoices", load: () => db.entities.Invoice.list("-created_date") },
        // Payments are Income records linked to invoices.
        income: { label: "Payments", load: () => db.entities.Income.list("-date_received") },
      });
      if ("invoices" in values) { setRecords(values.invoices || []); setInvoicesLoaded(true); }
      if ("income" in values) { setIncomeEntries(values.income || []); setIncomeLoaded(true); }
      setLoadFailures(failed);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  // Templates are Invoice records too; they never appear in the list or totals.
  const invoices = records.filter(isRealInvoice);
  const templates = records.filter((record) => record.is_template);
  const clientMap = lookups.clientMap || {};
  const paymentActions = usePaymentActions({ incomeEntries, clientFor: (inv) => clientMap[inv.client_id], onChanged: load });
  const stateOf = (inv) => invoicePaymentState(inv, incomeEntries);

  const sendPaymentLink = async (inv) => {
    setPaying(inv.id);
    try {
      const isFramed = window.self !== window.top;
      const checkoutTab = isFramed ? window.open("", "_blank") : null;
      if (isFramed && !checkoutTab) throw new Error("Allow popups to continue to checkout.");
      if (checkoutTab) checkoutTab.opener = null;

      const res = await db.functions.invoke("createCheckoutSession", {
        invoice_id: inv.id,
        origin: window.location.origin,
      });
      const url = res.url;
      if (!url) throw new Error(res.error || "Failed to create checkout session");

      if (checkoutTab) {
        checkoutTab.location.replace(url);
      } else {
        window.location.assign(url);
      }
    } catch (e) {
      console.error(e);
      toast({ title: "Could not start the payment", description: e.message || "Failed to start checkout", variant: "destructive" });
    } finally {
      setPaying(null);
    }
  };

  // --- Templates ---------------------------------------------------------------

  const duplicateTemplate = async (template) => {
    setBusy(template.id);
    try {
      await db.entities.Invoice.create({ ...templateFields(template), template_name: `Copy of ${template.template_name || "template"}`, is_template: true, status: "draft" });
      await load();
    } catch (error) {
      toast({ title: "Could not duplicate the template", description: error.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const deleteTemplate = async (template) => {
    if (!(await confirmAction({ title: `Delete the template “${template.template_name || "Untitled"}”?`, description: "Invoices made from it are not changed.", confirmLabel: "Delete template", destructive: true }))) return;
    setBusy(template.id);
    try {
      await db.entities.Invoice.delete(template.id);
      await load();
    } catch (error) {
      toast({ title: "Could not delete the template", description: error.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const toggleDefault = async (template) => {
    setBusy(template.id);
    try {
      // Only one default at a time.
      await Promise.all(templates.filter((item) => item.is_default && item.id !== template.id).map((item) => db.entities.Invoice.update(item.id, { is_default: false })));
      await db.entities.Invoice.update(template.id, { is_default: !template.is_default });
      await load();
    } catch (error) {
      toast({ title: "Could not change the default", description: error.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  // Totals in the workspace currency. Collected is what was received: payments
  // (cash and TDS) on invoices, and older invoices marked paid with none recorded.
  // Outstanding is each open invoice's live balance. Proformas never count;
  // records in another currency without a rate are left out, and said so.
  const counted = invoices.filter(countsInTotals);
  const countedIds = new Set(counted.map((inv) => inv.id));
  const received = incomeItems(counted.filter((i) => i.status === "paid"), incomeEntries.filter((entry) => countedIds.has(entry.invoice_id)), undefined, { invoices: counted });
  const paid = {
    total: round2(received.items.reduce((sum, item) => sum + item.base, 0)),
    tax: round2(received.items.reduce((sum, item) => sum + item.tax, 0)),
    missing: received.missingInvoices,
  };
  const pending = sumOpenBalances(counted, incomeEntries);
  const draft = sumInvoices(counted.filter((i) => i.status === "draft"));
  const leftOut = [...paid.missing, ...pending.missing, ...draft.missing];
  const leftOutIds = new Set(leftOut.map((inv) => inv.id));
  const notices = [
    ...missingRateNotices(leftOut, { one: "invoice", many: "invoices" }),
    ...missingRateNotices(received.missingIncome, { one: "payment", many: "payments" }),
  ];
  const todayKey = todayISO();
  const checkList = invoices.filter((inv) => stateOf(inv).checkPayments);
  const dueList = paymentsDue(invoices, incomeEntries, todayKey).map(({ invoice }) => invoice);
  const recurringDrafts = invoices.filter(isRecurringDraft);
  let shownInvoices = invoices;
  if (missingOnly) shownInvoices = invoices.filter((inv) => leftOutIds.has(inv.id));
  else if (filter === "check_payments") shownInvoices = checkList;
  else if (filter === "payments_due") shownInvoices = dueList;
  else if (filter === "recurring_drafts") shownInvoices = recurringDrafts;
  // Drafts on top, then by number, newest first.
  shownInvoices = [...shownInvoices].sort(compareInvoicesForList);
  const taxHint = (sum) => (sum.tax > 0 ? `Includes ${formatCurrency(sum.tax)} tax` : undefined);

  // --- Row actions: one main button and a "More actions" menu per invoice -------

  const clientNameOf = (inv) => clientMap[inv.client_id]?.company_name || clientMap[inv.client_id]?.name || inv.client_snapshot?.name || "";
  const rowOf = (inv) => {
    const totals = storedTotals(inv);
    const state = stateOf(inv);
    const currency = recordCurrency(inv);
    const notCounted = isProforma(inv) || ["draft", "cancelled"].includes(inv.status);
    return {
      totals, state, currency,
      clientName: clientNameOf(inv),
      payments: paymentsFor(inv, incomeEntries),
      shownStatus: notCounted ? inv.status : state.status,
      receivedText: isProforma(inv) || inv.status === "draft" ? "—" : formatCurrency(state.legacyPaid ? state.payable : state.received, currency),
      balanceText: notCounted ? "—" : formatCurrency(state.balance, currency),
    };
  };

  const removeDraft = async (inv, row) => {
    if (!(await confirmAction(deleteDraftConfirmation(inv, row.clientName)))) return;
    setBusy(inv.id);
    try {
      // Checked again against the saved invoice: only drafts are ever deleted.
      await deleteDraftInvoice(inv.id);
      toast({ title: "Draft deleted", description: row.clientName ? `The draft for ${row.clientName} was removed.` : "The draft was removed." });
      await load();
    } catch (error) {
      toast({ title: "Could not delete the draft", description: error?.message || "Please try again.", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const copyWhatsapp = async (inv, row) => {
    try {
      await navigator.clipboard.writeText(invoiceWhatsappMessage(inv, row.state, clientMap[inv.client_id]?.contact_person || row.clientName));
      toast({ title: "Message copied", description: "Paste it into WhatsApp. Nothing was sent." });
    } catch {
      toast({ title: "Could not copy the message", description: "Your browser did not allow copying. Open the invoice and copy the details from there.", variant: "destructive" });
    }
  };

  const actionsFor = (inv, row) => {
    const { state, payments } = row;
    const client = clientMap[inv.client_id];
    const view = { label: "View", to: `/invoices/${inv.id}`, icon: Eye };
    const common = [
      { label: "Duplicate", to: `/invoices/new?copy=${encodeURIComponent(inv.id)}&mode=duplicate`, icon: Copy },
      { label: "Export as PDF", onSelect: () => downloadInvoicePdf(inv, client, state, toast), icon: FileDown },
      { label: "Print", onSelect: () => printInvoicePdf(inv, client, state, toast), icon: Printer },
    ];
    if ((inv.status || "draft") === "draft") {
      return {
        main: { label: "Mark as sent", to: `/invoices/${inv.id}?action=send`, icon: Send },
        items: [
          view,
          { label: "Edit", to: `/invoices/${inv.id}`, icon: Pencil },
          ...common,
          canDeleteInvoice(inv) && { label: "Delete", onSelect: () => removeDraft(inv, row), icon: Trash2, destructive: true, separatorBefore: true, disabled: busy === inv.id },
        ],
      };
    }
    if (inv.status === "cancelled") return { main: view, items: common };
    if (row.shownStatus === "paid") {
      const withReceipts = payments.filter((payment) => Number(payment.amount) > 0 || Number(payment.tds_amount) > 0);
      return {
        main: view,
        items: [
          withReceipts.length > 0 && {
            label: "Receipts", icon: ReceiptText,
            children: withReceipts.map((payment) => ({
              key: payment.id,
              label: `${payment.receipt_number || "Receipt"} · ${formatCurrency(payment.amount, recordCurrency(payment))} · ${formatDate(payment.date_received)}`,
              onSelect: () => paymentActions.receipt(inv, payment),
            })),
          },
          ...common,
        ],
      };
    }
    // Sent, viewed, part paid, overdue.
    const record = canRecordPayment(inv, state, incomeLoaded);
    const revisable = incomeLoaded && canReviseOrCancel(inv, payments);
    // Online payment charges the full total until the updated payment function
    // is deployed, so it is offered only when nothing is paid and no advance is deducted.
    const canPay = record && !(row.totals.advance > 0) && state.credited === 0;
    return {
      main: record ? { label: "Record payment", onClick: () => paymentActions.record(inv), icon: Wallet, disabled: Boolean(paymentActions.busy) } : view,
      items: [
        record && view,
        ...common,
        { label: "Copy WhatsApp message", onSelect: () => copyWhatsapp(inv, row), icon: MessageCircle },
        record && { label: "Mark as paid", onSelect: () => paymentActions.record(inv, { final: true }), icon: CheckCircle2, disabled: Boolean(paymentActions.busy) },
        canPay && { label: paying === inv.id ? "Starting payment…" : "Pay online", onSelect: () => sendPaymentLink(inv), icon: CreditCard, disabled: paying === inv.id },
        isProforma(inv) && { label: "Create invoice from this proforma", to: `/invoices/new?copy=${encodeURIComponent(inv.id)}&mode=invoice`, icon: FilePlus2 },
        revisable && { label: "Create revised copy", to: `/invoices/new?copy=${encodeURIComponent(inv.id)}&mode=revise`, icon: Pencil, separatorBefore: true },
        revisable && { label: "Cancel invoice", to: `/invoices/${inv.id}?action=cancel`, icon: Ban, destructive: true },
      ],
    };
  };

  return (
    <div>
      <PageHeader
        title="Invoices"
        description="Bill clients and track payments"
        action={<Button asChild><Link to="/invoices/new"><Plus className="mr-2 h-4 w-4" /> New Invoice</Link></Button>}
      />

      {!invoicesLoaded && !loading ? (
        <LoadErrorPanel what="invoices" onRetry={load} retrying={loading} />
      ) : <>
      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={loading} />
      <SummaryRow label="Invoice summary" focusable className="mb-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Invoices" value={invoices.length} icon={Receipt} loading={!invoicesLoaded} />
        <StatCard label="Collected" value={formatCurrency(paid.total)} icon={IndianRupee} tone="success" hint={taxHint(paid)} loading={!invoicesLoaded} />
        <StatCard label="Outstanding" value={formatCurrency(pending.total)} icon={Clock} tone="warning" hint={taxHint(pending)} loading={!invoicesLoaded} />
        <StatCard label="Draft" value={formatCurrency(draft.total)} icon={Receipt} loading={!invoicesLoaded} />
      </SummaryRow>
      {invoicesLoaded && (
        <MissingRateNotice
          notices={notices}
          action={missingOnly
            ? { label: "Show all invoices", onClick: () => showMissingOnly(false) }
            : { label: "Show them", onClick: () => showMissingOnly(true) }}
        />
      )}
      {invoicesLoaded && !incomeLoaded && (
        <p role="alert" className="mb-4 text-sm text-amber-700 dark:text-amber-400">Payments could not be loaded, so Collected, Outstanding and balances may be wrong, and recording payments is turned off.</p>
      )}
      {invoicesLoaded && (checkList.length > 0 || dueList.length > 0 || recurringDrafts.length > 0 || filter) && (
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter invoices">
          <Button size="sm" variant={!filter ? "default" : "outline"} onClick={() => setParam("filter", "")}>All</Button>
          <Button size="sm" variant={filter === "payments_due" ? "default" : "outline"} onClick={() => setParam("filter", "payments_due")}>Payments due ({dueList.length})</Button>
          <Button size="sm" variant={filter === "check_payments" ? "default" : "outline"} onClick={() => setParam("filter", "check_payments")}>Check payments ({checkList.length})</Button>
          <Button size="sm" variant={filter === "recurring_drafts" ? "default" : "outline"} onClick={() => setParam("filter", "recurring_drafts")}>Recurring drafts ({recurringDrafts.length})</Button>
        </div>
      )}
      {invoicesLoaded && filter === "check_payments" && checkList.length > 0 && (
        <p className="mb-4 text-sm text-muted-foreground">These were marked paid before payments were recorded, and their recorded payments come to less than the total. They have not been changed: check the payments on each one.</p>
      )}
      {invoicesLoaded && missingOnly && !notices.length && (
        <p className="mb-4 text-sm text-muted-foreground">Every invoice has the rate it needs. <button type="button" className="underline" onClick={() => showMissingOnly(false)}>Show all invoices</button></p>
      )}

      {!invoicesLoaded ? (
        <ListSkeleton rows={5} label="Loading invoices" />
      ) : phone ? (
        <ul className="space-y-3" aria-label="Invoices">
          {shownInvoices.map((inv) => {
            const row = rowOf(inv);
            return (
              <li key={inv.id} className="cursor-pointer rounded-xl border bg-card p-4" onClick={rowOpener(() => navigate(`/invoices/${inv.id}`))}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link to={`/invoices/${inv.id}`} className="font-medium hover:text-primary hover:underline">{displayNumber(inv)}</Link>
                    <p className="truncate text-sm text-muted-foreground">{row.clientName || "No client"}</p>
                  </div>
                  <StatusBadge status={row.shownStatus} label={STATUS_LABELS[row.shownStatus]} />
                </div>
                <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                  <div><dt className="text-xs text-muted-foreground">Total</dt><dd className="font-semibold">{formatCurrency(row.state.payable, row.currency)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Received</dt><dd>{row.receivedText}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Balance</dt><dd className="font-semibold">{row.balanceText}</dd></div>
                </dl>
                <p className="mt-2 text-xs text-muted-foreground">{inv.due_date ? `Due ${formatDate(inv.due_date)}` : "No due date"}</p>
                <RowActions name={displayNumber(inv)} {...actionsFor(inv, row)} className="mt-3 justify-start" />
              </li>
            );
          })}
          {invoices.length === 0 && <li className="py-8 text-center text-muted-foreground">No invoices yet</li>}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[880px] text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Invoice</th>
                <th className="px-4 py-3 text-left font-medium">Client</th>
                <th className="px-4 py-3 text-left font-medium">Total</th>
                <th className="px-4 py-3 text-left font-medium">Received</th>
                <th className="px-4 py-3 text-left font-medium">Balance</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-left font-medium">Due</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shownInvoices.map((inv) => {
                const row = rowOf(inv);
                const { totals, state, currency } = row;
                return (
                  <tr key={inv.id} className="cursor-pointer border-t hover:bg-muted/40" onClick={rowOpener(() => navigate(`/invoices/${inv.id}`))}>
                    <td className="px-4 py-3">
                      <Link to={`/invoices/${inv.id}`} className="font-medium hover:text-primary hover:underline">{displayNumber(inv)}</Link>
                      {isProforma(inv) && <span className="block text-xs text-muted-foreground">Proforma, not income</span>}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{row.clientName || "No client"}</td>
                    <td className="px-4 py-3 font-semibold">
                      {formatCurrency(state.payable, currency)}
                      {totals.advance > 0 && <span className="block text-xs font-normal text-muted-foreground">After advance, of {formatCurrency(totals.total, currency)}</span>}
                      {leftOutIds.has(inv.id) && <span className="block text-xs font-normal text-amber-700 dark:text-amber-400">No exchange rate</span>}
                    </td>
                    <td className="px-4 py-3">
                      {row.receivedText}
                      {state.tds > 0 && <span className="block text-xs text-muted-foreground">+ TDS {formatCurrency(state.tds, currency)}</span>}
                    </td>
                    <td className="px-4 py-3 font-semibold">{row.balanceText}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.shownStatus} label={STATUS_LABELS[row.shownStatus]} />
                      {state.checkPayments && <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">Check payments</span>}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{formatDate(inv.due_date)}</td>
                    <td className="px-4 py-3"><RowActions name={displayNumber(inv)} {...actionsFor(inv, row)} /></td>
                  </tr>
                );
              })}
              {invoices.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">No invoices yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {invoicesLoaded && (
        <section aria-labelledby="invoice-templates" className="mt-8">
          <h2 id="invoice-templates" className="mb-1 font-heading text-sm font-semibold">Templates ({templates.length})</h2>
          <p className="mb-3 text-xs text-muted-foreground">Save one from any invoice with “Save as template”. New invoices start from the default template.</p>
          {templates.length > 0 && (
            <ul className="divide-y rounded-xl border">
              {templates.map((template) => {
                const name = template.template_name || "Untitled template";
                return (
                  <li key={template.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                    <span className="font-medium">
                      {name}
                      {template.is_default && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">Default</span>}
                    </span>
                    <span className="flex flex-wrap gap-1">
                      <Button asChild size="sm" variant="ghost"><Link to={`/invoices/new?template=${encodeURIComponent(template.id)}`} aria-label={`Use template ${name}`}>Use</Link></Button>
                      <Button asChild size="sm" variant="ghost"><Link to={`/invoices/${template.id}`} aria-label={`Edit template ${name}`}><Pencil className="mr-1 h-4 w-4" aria-hidden="true" />Edit</Link></Button>
                      <Button size="sm" variant="ghost" disabled={busy === template.id} onClick={() => duplicateTemplate(template)} aria-label={`Duplicate template ${name}`}><Copy className="mr-1 h-4 w-4" aria-hidden="true" />Duplicate</Button>
                      <Button size="sm" variant="ghost" disabled={busy === template.id} onClick={() => toggleDefault(template)} aria-label={template.is_default ? `Remove ${name} as default` : `Set ${name} as default`}><Star className="mr-1 h-4 w-4" aria-hidden="true" />{template.is_default ? "Default" : "Set as default"}</Button>
                      <Button size="sm" variant="ghost" className="text-destructive" disabled={busy === template.id} onClick={() => deleteTemplate(template)} aria-label={`Delete template ${name}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      </>}
      {paymentActions.dialog}
    </div>
  );
}
