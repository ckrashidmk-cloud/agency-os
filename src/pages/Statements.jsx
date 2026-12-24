import React, { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useLookups } from "@/hooks/useLookups";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { Copy, FileDown, FileSpreadsheet } from "lucide-react";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { privateSettingsService } from "@/lib/privateSettingsService";
import { agencyDetails } from "@/lib/invoiceDocument";
import { AGEING_BUCKETS, buildStatements, whatsappMessage } from "@/lib/statements";
import { noticeStaleBuild } from "@/lib/staleBuild";

const NONE = "__none__";
/** The start of the financial year (1 April) that today is in. */
const yearStart = (today) => {
  const [year, month] = today.split("-").map(Number);
  return `${month >= 4 ? year : year - 1}-04-01`;
};

function StatementCard({ statement, client, from, to, settings }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const money = (value) => formatCurrency(value, statement.currency);
  const agency = agencyDetails(settings);
  const message = whatsappMessage(statement, { clientName: client?.contact_person || client?.company_name || client?.name || "", agencyName: agency.name, from, to });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast({ title: "Message copied", description: "Paste it into WhatsApp." });
    } catch {
      toast({ title: "Could not copy", description: "Select the message and copy it yourself.", variant: "destructive" });
    }
  };

  const pdf = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const [{ buildStatementPdf }, { loadLogo }, bank] = await Promise.all([
        import("@/lib/statementPdf"),
        import("@/lib/pdfAssets"),
        privateSettingsService.load().then((result) => result.bank).catch(() => null),
      ]);
      const logo = await loadLogo(settings.logo_url || "").catch(() => null);
      const name = String(client?.company_name || client?.name || "client").replace(/[^A-Za-z0-9-]+/g, "-");
      buildStatementPdf(statement, { client, agency, bank, logo, from, to }).save(`Statement-${name}-${statement.currency}-${to}.pdf`);
    } catch (error) {
      console.error("Statement PDF failed:", error);
      if (noticeStaleBuild(error)) return;
      toast({ title: "Could not make the PDF", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Statement in ${statement.currency}`} className="rounded-xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-base font-semibold">{statement.currency} statement</h2>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={pdf} disabled={busy}><FileDown className="mr-1 h-4 w-4" aria-hidden="true" />{busy ? "Making PDF…" : "Download PDF"}</Button>
          <Button size="sm" variant="outline" onClick={copy}><Copy className="mr-1 h-4 w-4" aria-hidden="true" />Copy WhatsApp message</Button>
        </div>
      </div>
      <dl className="mb-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
        {[
          ["Opening balance", statement.opening],
          ["Invoices", statement.totals.invoiced],
          ["Payments", statement.totals.paid],
          ["TDS", statement.totals.tds],
          ["Closing balance", statement.closing],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border p-2"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-semibold">{money(value)}</dd></div>
        ))}
      </dl>
      {statement.totals.markedPaid > 0 && <p className="mb-3 text-xs text-muted-foreground">Includes {money(statement.totals.markedPaid)} on older invoices marked paid without payments recorded.</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Statement rows</caption>
          <thead className="bg-muted/50 text-left">
            <tr><th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Details</th><th className="px-3 py-2 text-right font-medium">Invoiced</th><th className="px-3 py-2 text-right font-medium">Received</th><th className="px-3 py-2 text-right font-medium">Balance</th></tr>
          </thead>
          <tbody>
            <tr className="border-t"><td className="px-3 py-2">{formatDate(from)}</td><td className="px-3 py-2 font-medium">Opening balance</td><td /><td /><td className="px-3 py-2 text-right">{money(statement.opening)}</td></tr>
            {statement.rows.map((row, index) => (
              <tr key={index} className="border-t">
                <td className="px-3 py-2">{formatDate(row.date)}</td>
                <td className="px-3 py-2">{row.label}{row.ref && row.kind !== "invoice" ? <span className="text-muted-foreground"> ({row.ref})</span> : null}</td>
                <td className="px-3 py-2 text-right">{row.debit ? money(row.debit) : ""}</td>
                <td className="px-3 py-2 text-right">{row.credit ? money(row.credit) : ""}</td>
                <td className="px-3 py-2 text-right">{money(row.balance)}</td>
              </tr>
            ))}
            <tr className="border-t font-semibold"><td className="px-3 py-2">{formatDate(to)}</td><td className="px-3 py-2">Closing balance</td><td /><td /><td className="px-3 py-2 text-right">{money(statement.closing)}</td></tr>
          </tbody>
        </table>
      </div>
      <h3 className="mb-2 mt-4 text-sm font-semibold">Ageing on {formatDate(to)}</h3>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {AGEING_BUCKETS.map(({ key, label }) => (
          <div key={key} className={`rounded-lg border p-2 ${key !== "current" && statement.ageing[key] > 0 ? "border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30" : ""}`}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-semibold">{money(statement.ageing[key])}</dd></div>
        ))}
      </dl>
      {statement.open.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {statement.open.map((item) => (
            <li key={item.invoice.id}>
              <Link className="underline" to={`/invoices/${item.invoice.id}`}>{item.number}</Link>: {money(item.balance)}{item.due_date ? `, due ${formatDate(item.due_date)}` : ""}{item.days_overdue > 0 ? ` (${item.days_overdue} days overdue)` : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 grid gap-1.5">
        <Label htmlFor={`whatsapp-${statement.currency}`}>WhatsApp message</Label>
        <Textarea id={`whatsapp-${statement.currency}`} readOnly rows={Math.min(10, message.split("\n").length)} value={message} />
      </div>
    </section>
  );
}

export default function Statements() {
  const lookups = useLookups();
  const { settings } = useWorkspaceSettings();
  const [searchParams, setSearchParams] = useSearchParams();
  const today = todayISO();
  const clientId = searchParams.get("client") || "";
  const from = searchParams.get("from") || yearStart(today);
  const to = searchParams.get("to") || today;
  const [data, setData] = useState({ invoices: [], income: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const setParam = (key, value) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [invoices, income] = await Promise.all([db.entities.Invoice.list("-created_date", 2000), db.entities.Income.list("-created_date", 5000)]);
      setData({ invoices: invoices || [], income: income || [] });
    } catch (error) {
      console.error("Statement data load failed:", error);
      setLoadError(error?.message || "The invoices and payments could not be loaded.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const clients = lookups.clients || [];
  const client = clients.find((item) => item.id === clientId) || null;
  const datesOk = from && to && from <= to;
  const statements = useMemo(
    () => (clientId && datesOk ? buildStatements({ clientId, invoices: data.invoices, incomeEntries: data.income, from, to }) : []),
    [clientId, datesOk, data, from, to],
  );

  return (
    <div>
      <PageHeader title="Statements" description="What a client owes over a period: invoices, payments, TDS and what is overdue." />
      <div className="mb-6 grid gap-3 rounded-xl border p-4 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor="statement-client">Client</Label>
          <Select value={clientId || NONE} onValueChange={(value) => setParam("client", value === NONE ? "" : value)}>
            <SelectTrigger id="statement-client" aria-label="Client"><SelectValue placeholder="Choose a client" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Choose a client</SelectItem>
              {clients.map((item) => <SelectItem key={item.id} value={item.id}>{item.company_name || item.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="statement-from">From</Label><Input id="statement-from" type="date" value={from} max={to} onChange={(event) => setParam("from", event.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="statement-to">To</Label><Input id="statement-to" type="date" value={to} min={from} onChange={(event) => setParam("to", event.target.value)} /></div>
        {!datesOk && <p role="alert" className="text-sm text-destructive sm:col-span-3">The start date must be on or before the end date.</p>}
      </div>
      {loading ? <ListSkeleton rows={4} label="Loading invoices and payments" />
        : loadError ? <LoadErrorPanel what="the statement" onRetry={load} />
          : !clientId ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
              <FileSpreadsheet className="mb-3 h-10 w-10" aria-hidden="true" />
              Choose a client to see their statement.
            </div>
          ) : statements.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">No sent invoices for this client up to {formatDate(to)}.</p>
          ) : (
            <div className="space-y-6">
              {statements.length > 1 && <p className="text-sm text-muted-foreground">This client has invoices in {statements.length} currencies, so there is one statement for each.</p>}
              {statements.map((statement) => <StatementCard key={statement.currency} statement={statement} client={client} from={from} to={to} settings={settings} />)}
            </div>
          )}
    </div>
  );
}
