import { db } from "@/lib/dataClient";
import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";


import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import InvoiceDialog from "@/components/invoices/InvoiceDialog";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Plus, Receipt, CreditCard, FileDown, CheckCircle2, Clock, IndianRupee } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/format";
import { privateSettingsService } from "@/lib/privateSettingsService";
import { baseAmountOf, isForeignCurrency, missingRateNotices, recordCurrency, sumInBase } from "@/lib/money";
import MissingRateNotice from "@/components/MissingRateNotice";
import { useToast } from "@/components/ui/use-toast";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";



export default function Invoices() {
  const lookups = useLookups();
  const [invoices, setInvoices] = useState([]);
  const [invoiceTasks, setInvoiceTasks] = useState([]);
  const [createdClients, setCreatedClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [loadFailures, setLoadFailures] = useState([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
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
      // Tasks only feed the invoice form; a failure there must not hide the invoices.
      const { values, failed } = await loadSettled({
        invoices: { label: "Invoices", load: () => db.entities.Invoice.list("-created_date", 200) },
        tasks: { label: "Tasks", load: () => db.entities.Task.list("-created_date", 500) },
      });
      if ("invoices" in values) { setInvoices(values.invoices || []); setInvoicesLoaded(true); }
      if ("tasks" in values) setInvoiceTasks(values.tasks || []);
      setLoadFailures(failed);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (inv) => { setEditing(inv); setDialogOpen(true); };

  const saveInvoice = async (formData) => {
    // Record when an invoice became paid, so monthly revenue (Targets) can count it.
    const becamePaid = formData.status === "paid" && editing?.status !== "paid";
    const invoiceData = becamePaid && !formData.paid_date
      ? { ...formData, paid_date: new Date().toISOString().slice(0, 10) }
      : formData;
    if (editing?.id) {
      await db.entities.Invoice.update(editing.id, invoiceData);
    } else {
      await db.entities.Invoice.create(invoiceData);
    }
    await load();
  };

  const createClient = async (clientData) => {
    const client = await db.entities.Client.create(clientData);
    const savedClient = client.data || client;
    setCreatedClients((current) => [...current.filter((item) => item.id !== savedClient.id), savedClient]);
    return savedClient;
  };

  const clientMap = {
    ...lookups.clientMap,
    ...Object.fromEntries(createdClients.map((client) => [client.id, client])),
  };
  const invoiceLookups = {
    ...lookups,
    clients: [...(lookups.clients || []), ...createdClients.filter((client) => !lookups.clientMap[client.id])],
    clientMap,
    tasks: invoiceTasks,
  };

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
      alert(e.message || "Failed to start checkout");
    } finally {
      setPaying(null);
    }
  };

  const markPaid = async (inv) => {
    // A paid invoice in another currency needs its rate, so totals can count it.
    if (isForeignCurrency(inv) && baseAmountOf(inv, "total_amount") == null) {
      toast({ title: "Add an exchange rate first", description: `${inv.invoice_number} is in ${recordCurrency(inv)}. Add its rate, then mark it paid.` });
      openEdit({ ...inv, status: "paid" });
      return;
    }
    try {
      await db.entities.Invoice.update(inv.id, {
        status: "paid",
        paid_date: new Date().toISOString().slice(0, 10),
      });
      load();
    } catch (e) { console.error(e); }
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
      buildInvoicePdf(inv, clientMap[inv.client_id], agency, { logo, bank }).save(`${inv.invoice_number}.pdf`);
    } catch (error) {
      console.error("Invoice PDF error:", error);
      toast({ title: "Could not make the PDF", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  // Totals are in the workspace currency, from each invoice's base amount.
  // Invoices in another currency without a rate are left out, and said so.
  const paid = sumInBase(invoices.filter((i) => i.status === "paid"), "total_amount");
  const pending = sumInBase(invoices.filter((i) => i.status === "sent" || i.status === "overdue"), "total_amount");
  const draft = sumInBase(invoices.filter((i) => i.status === "draft"), "total_amount");
  const leftOut = [...paid.missing, ...pending.missing, ...draft.missing];
  const leftOutIds = new Set(leftOut.map((inv) => inv.id));
  const notices = missingRateNotices(leftOut, { one: "invoice", many: "invoices" });
  const shownInvoices = missingOnly ? invoices.filter((inv) => leftOutIds.has(inv.id)) : invoices;

  return (
    <div>
      <PageHeader
        title="Invoices"
        description="Bill clients and collect payments via Stripe"
        action={<Button onClick={openNew}><Plus className="mr-2 h-4 w-4" /> New Invoice</Button>}
      />

      {!invoicesLoaded && !loading ? (
        <LoadErrorPanel what="invoices" onRetry={load} retrying={loading} />
      ) : <>
      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={loading} />
      <SummaryRow label="Invoice summary" focusable className="mb-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Invoices" value={invoices.length} icon={Receipt} loading={!invoicesLoaded} />
        <StatCard label="Collected" value={formatCurrency(paid.total)} icon={IndianRupee} tone="success" loading={!invoicesLoaded} />
        <StatCard label="Outstanding" value={formatCurrency(pending.total)} icon={Clock} tone="warning" loading={!invoicesLoaded} />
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
          <table className="w-full min-w-[640px] text-sm">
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
              {shownInvoices.map((inv) => (
                <tr key={inv.id} className="border-t">
                  <td className="cursor-pointer px-4 py-3 font-medium hover:text-primary" onClick={() => openEdit(inv)}>{inv.invoice_number}</td>
                  <td className="px-4 py-3 text-muted-foreground">{clientMap[inv.client_id]?.company_name || "No client"}</td>
                  <td className="px-4 py-3 font-semibold">
                    {formatCurrency(inv.total_amount, recordCurrency(inv))}
                    {leftOutIds.has(inv.id) && <span className="block text-xs font-normal text-amber-700 dark:text-amber-400">No exchange rate</span>}
                  </td>
                  <td className="px-4 py-3"><StatusBadge status={inv.status} /></td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDate(inv.due_date)}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      {inv.status !== "paid" && (
                        <Button size="sm" variant="outline" onClick={() => sendPaymentLink(inv)} disabled={paying === inv.id}>
                          <CreditCard className="mr-1 h-3 w-3" /> {paying === inv.id ? "…" : "Pay"}
                        </Button>
                      )}
                      {inv.status !== "paid" && (
                        <Button size="sm" variant="ghost" onClick={() => markPaid(inv)} title="Mark paid">
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => exportPDF(inv)} title="Export PDF">
                        <FileDown className="h-4 w-4" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {invoices.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">No invoices yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      </>}

      <InvoiceDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        invoice={editing}
        lookups={invoiceLookups}
        onSave={saveInvoice}
        onCreateClient={createClient}
      />
    </div>
  );
}