import { db } from "@/lib/dataClient";
import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Plus, Receipt, CreditCard, FileDown, CheckCircle2, Clock, IndianRupee, Copy, Pencil, Star, Trash2 } from "lucide-react";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { privateSettingsService } from "@/lib/privateSettingsService";
import { baseAmountOf, isForeignCurrency, missingRateNotices, recordCurrency, sumInvoices } from "@/lib/money";
import { countsInTotals, displayNumber, isProforma, isRealInvoice, storedTotals, templateFields } from "@/lib/invoices";
import MissingRateNotice from "@/components/MissingRateNotice";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";

const OPEN_STATUSES = ["sent", "viewed", "overdue"];

export default function Invoices() {
  const lookups = useLookups();
  const navigate = useNavigate();
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [loadFailures, setLoadFailures] = useState([]);
  const [paying, setPaying] = useState(null);
  const [busy, setBusy] = useState("");
  const { toast } = useToast();
  // ?missing_rate=1 (from the totals notices) lists only invoices left out of totals.
  const [searchParams, setSearchParams] = useSearchParams();
  const missingOnly = searchParams.get("missing_rate") === "1";
  const showMissingOnly = (on) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    if (on) next.set("missing_rate", "1"); else next.delete("missing_rate");
    return next;
  }, { replace: true });

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        invoices: { label: "Invoices", load: () => db.entities.Invoice.list("-created_date", 500) },
      });
      if ("invoices" in values) { setRecords(values.invoices || []); setInvoicesLoaded(true); }
      setLoadFailures(failed);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  // Templates are Invoice records too; they never appear in the list or totals.
  const invoices = records.filter(isRealInvoice);
  const templates = records.filter((record) => record.is_template);
  const clientMap = lookups.clientMap || {};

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

  const markPaid = async (inv) => {
    // A paid invoice in another currency needs its rate, so totals can count it.
    if (isForeignCurrency(inv) && baseAmountOf(inv, "total_amount") == null) {
      toast({ title: "Add an exchange rate first", description: `${displayNumber(inv)} is in ${recordCurrency(inv)}. Add its rate, then mark it paid.` });
      navigate(`/invoices/${inv.id}`);
      return;
    }
    if (!(await confirmAction({ title: `Mark ${displayNumber(inv)} as paid?`, description: `It is counted as income on ${formatDate(todayISO())}.`, confirmLabel: "Mark as paid" }))) return;
    try {
      await db.entities.Invoice.update(inv.id, { status: "paid", paid_date: todayISO() });
      load();
    } catch (e) {
      console.error(e);
      toast({ title: "Could not mark it paid", description: e.message || "Please try again.", variant: "destructive" });
    }
  };

  const exportPDF = async (inv) => {
    try {
      // Loaded only now: jsPDF and the embedded font are large.
      const [{ buildInvoicePdf, agencyDetails }, { loadLogo }] = await Promise.all([import("@/lib/invoicePdf"), import("@/lib/pdfAssets")]);
      const agency = agencyDetails();
      // Bank details are admin-only, so they are read only when a PDF is made.
      const [logo, bank] = await Promise.all([
        loadLogo(agency.logoUrl),
        privateSettingsService.load().then((result) => result.bank).catch((error) => {
          console.error("Bank details load failed:", error);
          toast({ title: "Bank details left out", description: "They could not be loaded, so the PDF was made without them." });
          return null;
        }),
      ]);
      if (agency.logoUrl && !logo) toast({ title: "Logo left out", description: "The logo could not be loaded, so the PDF was made without it." });
      buildInvoicePdf(inv, clientMap[inv.client_id], agency, { logo, bank }).save(`${(inv.invoice_number || "draft-invoice").replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`);
    } catch (error) {
      console.error("Invoice PDF error:", error);
      toast({ title: "Could not make the PDF", description: error.message || "Please try again.", variant: "destructive" });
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

  // Totals are balances due, in the workspace currency. Proformas never count;
  // invoices in another currency without a rate are left out, and said so.
  const counted = invoices.filter(countsInTotals);
  const paid = sumInvoices(counted.filter((i) => i.status === "paid"));
  const pending = sumInvoices(counted.filter((i) => OPEN_STATUSES.includes(i.status)));
  const draft = sumInvoices(counted.filter((i) => i.status === "draft"));
  const leftOut = [...paid.missing, ...pending.missing, ...draft.missing];
  const leftOutIds = new Set(leftOut.map((inv) => inv.id));
  const notices = missingRateNotices(leftOut, { one: "invoice", many: "invoices" });
  const shownInvoices = missingOnly ? invoices.filter((inv) => leftOutIds.has(inv.id)) : invoices;
  const taxHint = (sum) => (sum.tax > 0 ? `Includes ${formatCurrency(sum.tax)} tax` : undefined);

  return (
    <div>
      <PageHeader
        title="Invoices"
        description="Bill clients and collect payments via Stripe"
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
      {invoicesLoaded && missingOnly && !notices.length && (
        <p className="mb-4 text-sm text-muted-foreground">Every invoice has the rate it needs. <button type="button" className="underline" onClick={() => showMissingOnly(false)}>Show all invoices</button></p>
      )}

      {!invoicesLoaded ? (
        <ListSkeleton rows={5} label="Loading invoices" />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Invoice</th>
                <th className="px-4 py-3 text-left font-medium">Client</th>
                <th className="px-4 py-3 text-left font-medium">Amount</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-left font-medium">Due</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shownInvoices.map((inv) => {
                const totals = storedTotals(inv);
                const open = OPEN_STATUSES.includes(inv.status) && !isProforma(inv);
                // Online payment charges the full total until the updated payment
                // function is deployed, so it is not offered when an advance is deducted.
                const canPay = open && !(totals.advance > 0);
                return (
                  <tr key={inv.id} className="border-t">
                    <td className="px-4 py-3">
                      <Link to={`/invoices/${inv.id}`} className="font-medium hover:text-primary hover:underline">{displayNumber(inv)}</Link>
                      {isProforma(inv) && <span className="block text-xs text-muted-foreground">Proforma, not income</span>}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{clientMap[inv.client_id]?.company_name || inv.client_snapshot?.name || "No client"}</td>
                    <td className="px-4 py-3 font-semibold">
                      {formatCurrency(totals.balance, recordCurrency(inv))}
                      {totals.advance > 0 && <span className="block text-xs font-normal text-muted-foreground">Balance of {formatCurrency(totals.total, recordCurrency(inv))}</span>}
                      {leftOutIds.has(inv.id) && <span className="block text-xs font-normal text-amber-700 dark:text-amber-400">No exchange rate</span>}
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={inv.status} /></td>
                    <td className="px-4 py-3 text-muted-foreground">{formatDate(inv.due_date)}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {canPay && (
                          <Button size="sm" variant="outline" onClick={() => sendPaymentLink(inv)} disabled={paying === inv.id}>
                            <CreditCard className="mr-1 h-3 w-3" /> {paying === inv.id ? "…" : "Pay"}
                          </Button>
                        )}
                        {open && (
                          <Button size="sm" variant="ghost" onClick={() => markPaid(inv)} aria-label={`Mark ${displayNumber(inv)} paid`} title="Mark paid">
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => exportPDF(inv)} aria-label={`Download PDF of ${displayNumber(inv)}`} title="Download PDF">
                          <FileDown className="h-4 w-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {invoices.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">No invoices yet</td></tr>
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
    </div>
  );
}
