import React, { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useLookups } from "@/hooks/useLookups";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { AlertTriangle, FileDown, FileSpreadsheet } from "lucide-react";
import { currencyCode, formatCurrency, formatDate, formatDuration, todayISO } from "@/lib/format";
import { agencyDetails } from "@/lib/invoiceDocument";
import { loadSettled } from "@/lib/loadSettled";
import { noticeStaleBuild } from "@/lib/staleBuild";
import { PERIODS, TIME_PERIODS, buildReports, cellValue, periodRange, previousRange, reportCsv, reportInputs } from "@/lib/reports";
import { NO_CLIENT, dailyHourly, scopeFor, tasksByClient, timeByClient, timeByStaff, whatsappSummary, worthIt } from "@/lib/timeReports";
import { useAuth } from "@/lib/AuthContext";
import { TimeReportView } from "@/components/reports/TimeReportViews";
import ClientReportDialog from "@/components/reports/ClientReportDialog";
import { ClipboardCopy, FileText } from "lucide-react";
import { cn } from "@/lib/utils";

// time: a time or task report (the filters apply). staff: staff may open it, with only their own figures.
const REPORTS = [
  { id: "profit", label: "Profit and loss", needs: ["invoices", "income", "expenses", "payslips"] },
  { id: "clients", label: "Income by client", needs: ["invoices", "income"] },
  { id: "ageing", label: "Unpaid by age", needs: ["invoices", "income"] },
  { id: "client-profit", label: "Client profit", needs: ["invoices", "income", "expenses", "timeLogs", "tasks"] },
  { id: "worth-it", label: "Worth it?", needs: ["invoices", "income", "expenses", "timeLogs", "tasks"], clientFilter: true },
  { id: "time-client", label: "Time by client", needs: ["timeLogs", "tasks"], time: true, staff: true },
  { id: "time-staff", label: "Time by staff", needs: ["timeLogs", "tasks"], time: true, staff: true },
  { id: "tasks-client", label: "Tasks by client", needs: ["timeLogs", "tasks"], time: true, staff: true },
  { id: "time-daily", label: "Daily and hourly", needs: ["timeLogs", "tasks"], time: true, staff: true },
  { id: "time", label: "Staff time", needs: ["timeLogs", "tasks"] },
  { id: "tax", label: "Tax and TDS", needs: ["invoices", "income", "expenses", "payslips"] },
  { id: "leads", label: "Leads", needs: ["leads", "leadValues"] },
];
// Every record, not only the latest ones (the data client reads them 1,000 at a time).
const LISTS = {
  invoices: { label: "Invoices", load: () => db.entities.Invoice.list("-created_date") },
  income: { label: "Payments and income", load: () => db.entities.Income.list("-date_received") },
  expenses: { label: "Expenses", load: () => db.entities.Expense.list("-date_incurred") },
  timeLogs: { label: "Time entries", load: () => db.entities.TimeLog.list("-created_date") },
  tasks: { label: "Tasks", load: () => db.entities.Task.list("-created_date") },
  payslips: { label: "Payslips", load: () => db.entities.Payslip.list("-month") },
  leads: { label: "Leads", load: () => db.entities.Lead.list("-created_date") },
  leadValues: { label: "Lead values", load: () => db.entities.LeadValue.list("-created_date") },
  posts: { label: "Posts", load: () => db.entities.SocialPost.list("-publish_date") },
};
// Staff load only their time and tasks: never money.
const STAFF_LISTS = ["timeLogs", "tasks"];

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

const numeric = (column) => ["money", "hours", "number", "duration"].includes(column.type);

function shown(value, column) {
  const plain = cellValue(value);
  if (plain === "" || plain == null) return "";
  if (column.type === "money") return formatCurrency(plain);
  if (column.type === "hours") return `${Number(plain).toFixed(2)} h`;
  if (column.type === "duration") return formatDuration(Number(plain));
  if (column.type === "date") return formatDate(plain);
  return String(plain);
}

/** A number that lists the records behind it when clicked. */
function Figure({ value, column, rowName, onOpen }) {
  const text = shown(value, column);
  const records = value && typeof value === "object" ? value.records || [] : [];
  if (!records.length) return <span>{text}</span>;
  return (
    <button
      type="button"
      onClick={() => onOpen(`${column.label || "Records"}${rowName ? `: ${rowName}` : ""}`, records)}
      className="min-h-11 rounded underline decoration-dotted underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-0"
      aria-label={`${text}, ${column.label || "records"}${rowName ? ` for ${rowName}` : ""}: show ${records.length} record${records.length === 1 ? "" : "s"}`}
    >
      {text}
    </button>
  );
}

function Section({ section, onOpen }) {
  const firstKey = section.columns[0]?.key;
  const nameOf = (row) => String(cellValue(row[firstKey]) || "");
  const renderRow = (row, index, strong = false) => (
    <tr key={index} className={cn("border-t", strong && "bg-muted/40 font-semibold")}>
      {section.columns.map((column) => (
        <td key={column.key} className={cn("px-3 py-2 align-top", numeric(column) && "text-right tabular-nums", column.key === "note" && "text-xs text-amber-800 dark:text-amber-300")}>
          {section.missing && column.key === "record"
            ? <Link to={row.record.records[0].to} className="underline underline-offset-4 hover:text-primary">{cellValue(row.record)}</Link>
            : <Figure value={row[column.key]} column={column} rowName={nameOf(row)} onOpen={onOpen} />}
        </td>
      ))}
    </tr>
  );
  return (
    <section className={cn("rounded-xl border", (section.missing || section.warning) && "border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/30")}>
      <h3 className="flex items-center gap-2 px-4 pt-4 font-heading text-sm font-semibold">
        {(section.missing || section.warning) && <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
        {section.title}
      </h3>
      {section.missing && <p className="px-4 pt-1 text-xs text-amber-900 dark:text-amber-200">These are in another currency and have no exchange rate, so the totals above leave them out. Open each one to add a rate.</p>}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead className="bg-muted/50 text-xs">
            <tr>{section.columns.map((column) => <th key={column.key} scope="col" className={cn("px-3 py-2 font-medium", numeric(column) ? "text-right" : "text-left")}>{column.label}</th>)}</tr>
          </thead>
          <tbody>
            {section.rows.map((row, index) => renderRow(row, index))}
            {!section.rows.length && <tr><td colSpan={section.columns.length} className="px-3 py-6 text-center text-muted-foreground">{section.empty || "Nothing in this period."}</td></tr>}
            {section.total && section.rows.length > 0 && renderRow(section.total, "total", true)}
          </tbody>
        </table>
      </div>
      {section.note && <p className="px-4 py-3 text-xs text-muted-foreground">{section.note}</p>}
    </section>
  );
}

function RecordsDialog({ open, title, records, onClose }) {
  const hours = records.some((record) => record.hours != null);
  const workspace = currencyCode();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{records.length} record{records.length === 1 ? "" : "s"} behind this number.</DialogDescription>
        </DialogHeader>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="bg-muted/50 text-xs">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">Date</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Record</th>
                {hours ? <th scope="col" className="px-3 py-2 text-right font-medium">Hours</th> : <th scope="col" className="px-3 py-2 text-right font-medium">Amount</th>}
                <th scope="col" className="px-3 py-2 text-right font-medium">In {workspace}</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record, index) => (
                <tr key={`${record.id}-${index}`} className="border-t">
                  <td className="whitespace-nowrap px-3 py-2">{formatDate(record.date)}</td>
                  <td className="px-3 py-2">
                    <span className="block text-xs text-muted-foreground">{record.kind}</span>
                    <Link to={record.to} className="underline underline-offset-4 hover:text-primary">{record.label}</Link>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{hours ? `${Number(record.hours || 0).toFixed(2)} h` : formatCurrency(record.amount, record.currency)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{record.base == null ? (hours ? "No staff cost set" : "No exchange rate") : formatCurrency(record.base)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function FinancialReports() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const lookups = useLookups();
  const { settings } = useWorkspaceSettings();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState([]);
  const [drill, setDrill] = useState(null);
  const [busy, setBusy] = useState(false);

  const [clientReportOpen, setClientReportOpen] = useState(false);
  const offered = isAdmin ? REPORTS : REPORTS.filter((report) => report.staff);
  const firstReport = offered[0].id;
  const reportId = offered.some((report) => report.id === searchParams.get("report")) ? searchParams.get("report") : firstReport;
  const meta = REPORTS.find((report) => report.id === reportId);
  // The time reports offer days and weeks; the money reports also quarters and years.
  const periods = meta.time ? TIME_PERIODS : PERIODS;
  const period = periods.some((item) => item.value === searchParams.get("period")) ? searchParams.get("period") : "month";
  // Kept in the address, so they stay when switching tabs.
  const filters = {
    clientId: searchParams.get("client") || "",
    userId: isAdmin ? searchParams.get("staff") || "" : "",
    projectId: searchParams.get("project") || "",
    billable: ["yes", "no"].includes(searchParams.get("billable")) ? searchParams.get("billable") : "",
  };
  const today = todayISO();
  const [custom, setCustom] = useState({ from: searchParams.get("from") || `${today.slice(0, 7)}-01`, to: searchParams.get("to") || today });
  const setParams = (changes) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([key, value]) => (value ? next.set(key, value) : next.delete(key)));
    return next;
  }, { replace: true });

  const load = async () => {
    setLoading(true);
    try {
      const lists = isAdmin ? LISTS : Object.fromEntries(STAFF_LISTS.map((key) => [key, LISTS[key]]));
      const { values, failed: failures } = await loadSettled(lists);
      // On a failed retry, keep what already loaded.
      setData((current) => ({ ...current, ...values }));
      setFailed(failures);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const range = period === "custom" ? periodRange("custom", custom) : periodRange(period, { today });
  const previous = previousRange(range);
  const missingLists = meta.needs.filter((key) => !(key in data));
  const ready = range && missingLists.length === 0 && lookups.loaded;

  const reports = useMemo(() => {
    if (!range || !Object.keys(data).length || !isAdmin) return null;
    return buildReports({
      invoices: data.invoices || [],
      incomeEntries: data.income || [],
      expenses: data.expenses || [],
      timeLogs: data.timeLogs || [],
      tasks: data.tasks || [],
      users: lookups.users || [],
      clients: lookups.clients || [],
      projects: lookups.projects || [],
      payslips: data.payslips || [],
      leads: data.leads || [],
      leadValues: data.leadValues || [],
    }, range, { today, previous });
  }, [data, lookups.users, lookups.clients, lookups.projects, range?.from, range?.to, previous?.from, today]);
  // What the time reports read: for staff, only their own time and tasks, and no money.
  const timeData = useMemo(() => scopeFor({
    timeLogs: data.timeLogs || [],
    tasks: data.tasks || [],
    users: lookups.users || [],
    clients: lookups.clients || [],
    projects: lookups.projects || [],
    posts: data.posts || [],
  }, user), [data, lookups.users, lookups.clients, lookups.projects, user]);
  const filterKey = JSON.stringify(filters);
  const report = useMemo(() => {
    if (!ready) return null;
    if (meta.time) {
      const make = { "time-client": timeByClient, "time-staff": timeByStaff, "tasks-client": tasksByClient, "time-daily": dailyHourly }[reportId];
      return make(timeData, range, filters, { today });
    }
    if (!isAdmin) return null;
    if (reportId === "worth-it") {
      return worthIt(reportInputs({
        invoices: data.invoices || [], incomeEntries: data.income || [], expenses: data.expenses || [], timeLogs: data.timeLogs || [], tasks: data.tasks || [],
        users: lookups.users || [], clients: lookups.clients || [], projects: lookups.projects || [], payslips: data.payslips || [],
      }), range, filters);
    }
    return reports?.find((item) => item.id === reportId) || null;
  }, [ready, reportId, timeData, reports, range?.from, range?.to, filterKey, today]);

  const fileBase = `${meta.label.replace(/[^A-Za-z0-9]+/g, "-")}-${range?.from || ""}-to-${range?.to || ""}`;
  const exportExcel = async () => {
    if (!report) return;
    try {
      const { buildXlsx, reportWorkbook } = await import("@/lib/xlsx");
      download(`${fileBase}.xlsx`, buildXlsx(reportWorkbook(report, range, { currency: currencyCode() })), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch (error) {
      console.error("Report Excel failed:", error);
      if (noticeStaleBuild(error)) return;
      toast({ title: "Could not make the Excel file", description: error?.message || "Please try again.", variant: "destructive" });
    }
  };
  const copySummary = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(whatsappSummary(report, range));
      toast({ title: "Summary copied", description: "Paste it in WhatsApp." });
    } catch {
      toast({ title: "Could not copy", description: "Your browser did not allow copying.", variant: "destructive" });
    }
  };
  const downloadClientReport = async (shown) => {
    if (busy) return;
    setBusy(true);
    try {
      const [{ buildClientReportPdf }, { loadLogo }] = await Promise.all([import("@/lib/clientReportPdf"), import("@/lib/pdfAssets")]);
      const agency = agencyDetails(settings);
      const logo = await loadLogo(agency.logoUrl || "").catch(() => null);
      buildClientReportPdf(shown, { agency, logo }).save(`Work-report-${shown.clientName.replace(/[^A-Za-z0-9]+/g, "-")}-${shown.month}.pdf`);
    } catch (error) {
      console.error("Client report failed:", error);
      if (noticeStaleBuild(error)) return;
      toast({ title: "Could not make the PDF", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  const exportCsv = () => {
    if (!report) return;
    // A byte order mark, so Excel reads client names with accents correctly (UTF-8).
    download(`${fileBase}.csv`, `\uFEFF${reportCsv(report, range)}`, "text/csv;charset=utf-8");
  };
  const exportPdf = async () => {
    if (!report || busy) return;
    setBusy(true);
    try {
      const [{ buildReportPdf }, { loadLogo }] = await Promise.all([import("@/lib/reportPdf"), import("@/lib/pdfAssets")]);
      const agency = agencyDetails(settings);
      const logo = await loadLogo(agency.logoUrl || "").catch(() => null);
      if (agency.logoUrl && !logo) toast({ title: "Logo left out", description: "The logo could not be loaded, so the PDF was made without it." });
      buildReportPdf(report, { agency, logo, range }).save(`${fileBase}.pdf`);
    } catch (error) {
      console.error("Report PDF failed:", error);
      if (noticeStaleBuild(error)) return;
      toast({ title: "Could not make the PDF", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Reports" description={isAdmin ? `Money, time and task reports. Money is in ${currencyCode()}, worked out the same way as Financials, Invoices and Statements.` : "Your own time and tasks."} />

      <LoadFailureBanner failed={failed} onRetry={load} retrying={loading} />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="report-period">Period</Label>
          <Select value={period} onValueChange={(value) => setParams({ period: value === "month" ? "" : value })}>
            <SelectTrigger id="report-period" className="h-11 w-52 md:h-10"><SelectValue /></SelectTrigger>
            <SelectContent>{periods.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {period === "custom" && (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor="report-from">From</Label>
              <Input id="report-from" type="date" className="h-11 md:h-10" value={custom.from} onChange={(event) => { setCustom((current) => ({ ...current, from: event.target.value })); setParams({ from: event.target.value }); }} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="report-to">To</Label>
              <Input id="report-to" type="date" className="h-11 md:h-10" value={custom.to} onChange={(event) => { setCustom((current) => ({ ...current, to: event.target.value })); setParams({ to: event.target.value }); }} />
            </div>
          </>
        )}
        {range && <p className="pb-2 text-sm text-muted-foreground">{range.label}{previous && !meta.time ? ` · compared with ${previous.label}` : ""}</p>}
      </div>
      {!range && <p role="alert" className="mb-4 text-sm text-destructive">Choose a start date on or before the end date.</p>}

      {(meta.time || meta.clientFilter) && (
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filters">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="report-client">Client</Label>
            <select id="report-client" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm md:h-10" value={filters.clientId} onChange={(event) => setParams({ client: event.target.value })}>
              <option value="">All clients</option>
              <option value={NO_CLIENT}>No client</option>
              {[...(lookups.clients || [])].sort((a, b) => String(a.company_name || "").localeCompare(String(b.company_name || ""))).map((client) => <option key={client.id} value={client.id}>{client.company_name || client.name}</option>)}
            </select>
          </div>
          {meta.time && isAdmin && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="report-staff">Staff</Label>
              <select id="report-staff" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm md:h-10" value={filters.userId} onChange={(event) => setParams({ staff: event.target.value })}>
                <option value="">Everyone</option>
                {(lookups.users || []).filter((person) => person.role !== "customer").map((person) => <option key={person.id} value={person.id}>{person.full_name || person.email}{(person.status || "active") !== "active" ? " (left)" : ""}</option>)}
              </select>
            </div>
          )}
          {meta.time && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="report-project">Project</Label>
              <select id="report-project" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm md:h-10" value={filters.projectId} onChange={(event) => setParams({ project: event.target.value })}>
                <option value="">All projects</option>
                {(lookups.projects || []).filter((project) => !filters.clientId || project.client_id === filters.clientId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </div>
          )}
          {meta.time && reportId !== "tasks-client" && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="report-billable">Billable</Label>
              <select id="report-billable" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm md:h-10" value={filters.billable} onChange={(event) => setParams({ billable: event.target.value })}>
                <option value="">Billable or not</option>
                <option value="yes">Billable only</option>
                <option value="no">Not billable only</option>
              </select>
            </div>
          )}
        </div>
      )}

      <div role="tablist" aria-label="Reports" className="mb-4 flex gap-1 overflow-x-auto rounded-lg bg-muted p-1">
        {offered.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === reportId}
            onClick={() => setParams({ report: item.id === firstReport ? "" : item.id })}
            className={cn("min-h-11 shrink-0 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9", item.id === reportId ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={meta.label}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-heading text-lg font-semibold">{meta.label}</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11 md:h-9" onClick={exportPdf} disabled={!report || busy}><FileDown className="mr-1.5 h-4 w-4" aria-hidden="true" />{busy ? "Making PDF…" : "Export PDF"}</Button>
            <Button variant="outline" className="h-11 md:h-9" onClick={exportExcel} disabled={!report}><FileSpreadsheet className="mr-1.5 h-4 w-4" aria-hidden="true" />Export Excel</Button>
            <Button variant="outline" className="h-11 md:h-9" onClick={exportCsv} disabled={!report}>Export CSV</Button>
            <Button variant="outline" className="h-11 md:h-9" onClick={copySummary} disabled={!report}><ClipboardCopy className="mr-1.5 h-4 w-4" aria-hidden="true" />Copy summary for WhatsApp</Button>
            {isAdmin && meta.time && <Button variant="outline" className="h-11 md:h-9" onClick={() => setClientReportOpen(true)}><FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />Client report</Button>}
          </div>
        </div>
        {!range ? null : loading && !report ? (
          <ListSkeleton rows={5} label="Loading report" />
        ) : missingLists.length ? (
          <LoadErrorPanel what={missingLists.map((key) => LISTS[key].label.toLowerCase()).join(", ")} onRetry={load} retrying={loading} />
        ) : !report ? (
          <ListSkeleton rows={5} label="Loading report" />
        ) : (
          meta.time ? <TimeReportView report={report} /> : (
            <div className="space-y-4">
              {report.sections.map((section) => <Section key={section.title} section={section} onOpen={(title, records) => setDrill({ title, records })} />)}
            </div>
          )
        )}
      </div>

      {isAdmin && clientReportOpen && (
        <ClientReportDialog
          open={clientReportOpen}
          onOpenChange={setClientReportOpen}
          data={timeData}
          clients={lookups.clients || []}
          initialClientId={filters.clientId && filters.clientId !== NO_CLIENT ? filters.clientId : ""}
          initialMonth={range?.from?.slice(0, 7) || ""}
          busy={busy}
          onDownload={downloadClientReport}
        />
      )}

      <RecordsDialog open={Boolean(drill)} title={drill?.title || ""} records={drill?.records || []} onClose={() => setDrill(null)} />
    </div>
  );
}
