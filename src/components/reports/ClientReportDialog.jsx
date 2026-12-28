// The monthly report for a client: choose the client and month, preview it, hide any
// line, then download the PDF. It never holds cost, rate, profit or internal notes.
import React, { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate, formatDuration, monthISO } from "@/lib/format";
import { clientMonthReport, visibleClientReport } from "@/lib/timeReports";
import { isOwnCompany } from "@/lib/ownCompany";

function Lines({ title, lines, hidden, onToggle, render, empty }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {!lines.length && <p className="text-sm text-muted-foreground">{empty}</p>}
      <ul className="space-y-1">
        {lines.map((line) => (
          <li key={line.id}>
            <label className={`flex min-h-11 items-start gap-3 rounded-md px-2 py-1.5 text-sm ${hidden.has(line.id) ? "text-muted-foreground line-through" : ""}`}>
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={!hidden.has(line.id)} onChange={() => onToggle(line.id)} aria-label={`Show ${line.title}`} />
              <span className="min-w-0 flex-1 break-words">{render(line)}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function ClientReportDialog({ open, onOpenChange, data, clients = [], initialClientId = "", initialMonth = "", onDownload, busy = false }) {
  const [clientId, setClientId] = useState(initialClientId);
  const [month, setMonth] = useState(initialMonth || monthISO());
  const [showStaff, setShowStaff] = useState(false);
  const [hidden, setHidden] = useState(() => new Set());
  const choices = clients.filter((client) => !isOwnCompany(client)).sort((a, b) => String(a.company_name || "").localeCompare(String(b.company_name || "")));
  const report = useMemo(() => (clientId && /^\d{4}-\d{2}$/.test(month) ? clientMonthReport(data, clientId, month, { showStaff }) : null), [data, clientId, month, showStaff]);
  const shown = report ? visibleClientReport(report, hidden) : null;
  const toggle = (id) => setHidden((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const change = (set) => (event) => { set(event.target.value); setHidden(new Set()); };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Client report</DialogTitle>
          <DialogDescription>Tasks done, posts published and hours for one client and one month. It never shows cost, rate, profit, internal notes or other clients.</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="client-report-client">Client</Label>
            <select id="client-report-client" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm" value={clientId} onChange={change(setClientId)}>
              <option value="">Choose a client</option>
              {choices.map((client) => <option key={client.id} value={client.id}>{client.company_name || client.name}</option>)}
            </select>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="client-report-month">Month</Label>
            <Input id="client-report-month" type="month" className="h-11 w-full min-w-0" value={month} onChange={change(setMonth)} />
          </div>
        </div>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={showStaff} onChange={(event) => setShowStaff(event.target.checked)} />
          Show staff names
        </label>
        {!report ? <p className="text-sm text-muted-foreground">Choose a client to see the report.</p> : (
          <div className="space-y-4 rounded-lg border p-3" aria-label="Preview">
            <p className="text-xs text-muted-foreground">Untick a line to leave it out of the PDF.</p>
            <Lines title={`Tasks done (${shown.tasksDone.length})`} lines={report.tasksDone} hidden={hidden} onToggle={toggle} empty="No tasks finished this month."
              render={(line) => <>{formatDate(line.date)} · {line.title}{line.staff ? ` · ${line.staff}` : ""}</>} />
            <Lines title={`Posts published (${shown.posts.length})`} lines={report.posts} hidden={hidden} onToggle={toggle} empty="No posts published this month."
              render={(line) => <>{formatDate(line.date)} · {line.title}</>} />
            <Lines title="Hours by task" lines={report.hours} hidden={hidden} onToggle={toggle} empty="No time recorded this month."
              render={(line) => <>{line.title} · {formatDuration(line.minutes)}{line.staff ? ` · ${line.staff}` : ""}</>} />
            <p className="border-t pt-2 text-sm font-semibold">Total hours: {formatDuration(shown.totalMinutes)}</p>
          </div>
        )}
        <Button className="h-11 w-full sm:w-auto" disabled={!shown || busy} onClick={() => onDownload(shown)}>{busy ? "Making PDF…" : "Download PDF"}</Button>
      </DialogContent>
    </Dialog>
  );
}
