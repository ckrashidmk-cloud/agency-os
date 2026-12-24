import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { AlertTriangle, CalendarClock, FileText, Pause, Pencil, Play, Plus, SkipForward, Trash2 } from "lucide-react";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { invoiceTotals } from "@/lib/invoices";
import {
  REPEATS, RECURRING_MIGRATION, isRecurringDraft, nextPeriod, pausePatch, resolvePeriods, resumePatch,
  runRecurring, scheduleAction, skipNextPatch,
} from "@/lib/recurring";

const repeatLabel = (schedule) => {
  const repeat = REPEATS.find((item) => item.value === schedule.repeat)?.label || "Monthly";
  const day = Number(schedule.day_of_month) || Number(String(schedule.start_date || "").slice(8, 10));
  return `${repeat}, day ${day}${day >= 29 ? " (or the month's last day)" : ""}`;
};

export function NotReadyPanel({ state, onRecheck, what = "Recurring invoices" }) {
  if (state === "checking") return <ListSkeleton rows={3} label="Checking the database" />;
  return (
    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
      <p className="font-medium">{state === "missing" ? "Database update needed" : "The database could not be checked"}</p>
      <p className="mt-1">
        {state === "missing"
          ? <>{what} are kept where only admins can read them. Run <code>{RECURRING_MIGRATION}</code>, then check again. Nothing is saved until then.</>
          : "Nothing is saved until the check confirms the database update has run."}
      </p>
      <Button size="sm" variant="outline" className="mt-3" onClick={onRecheck}>Check again</Button>
    </div>
  );
}

/** Missed periods for one schedule: tick the ones to make; the rest are skipped. */
function MissedPeriods({ entry, client, onDone }) {
  const { toast } = useToast();
  const [chosen, setChosen] = useState([]);
  const [busy, setBusy] = useState(false);
  const toggle = (period) => setChosen((current) => (current.includes(period) ? current.filter((item) => item !== period) : [...current, period]));
  const apply = async () => {
    if (busy) return;
    const skipped = entry.periods.filter((period) => !chosen.includes(period));
    const parts = [
      chosen.length ? `${chosen.length} draft${chosen.length === 1 ? " is" : "s are"} made (${chosen.map(formatDate).join(", ")}).` : "",
      skipped.length ? `${skipped.length} period${skipped.length === 1 ? " is" : "s are"} skipped and never made (${skipped.map(formatDate).join(", ")}).` : "",
    ];
    if (!(await confirmAction({
      title: `${entry.schedule.name || "Recurring invoice"}: ${chosen.length ? "make the chosen drafts?" : "skip these periods?"}`,
      description: `${parts.filter(Boolean).join(" ")} Drafts are never sent or emailed.`,
      confirmLabel: chosen.length ? `Make ${chosen.length} draft${chosen.length === 1 ? "" : "s"}` : "Skip them",
    }))) return;
    setBusy(true);
    try {
      const { made, failed } = await resolvePeriods(entry.schedule, { make: chosen, listed: entry.periods });
      if (failed.length) {
        toast({ title: `${failed.length} draft${failed.length === 1 ? "" : "s"} could not be made`, description: `${failed.map((item) => formatDate(item.period)).join(", ")}: ${failed[0].error?.message || "please try again"}. They stay listed.`, variant: "destructive" });
      } else {
        toast({ title: made.length ? `${made.length} draft${made.length === 1 ? "" : "s"} made` : "Periods skipped", description: made.length ? "Check them in Invoices before sending." : undefined });
      }
      await onDone();
    } catch (error) {
      toast({ title: "Could not update the schedule", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-sm font-medium">{entry.schedule.name || "Recurring invoice"}{client ? ` · ${client.company_name || client.name}` : ""}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {entry.schedule.needs_review ? "These came due while it was paused." : "These periods were missed."} Tick the ones to make as drafts. The others are skipped.
      </p>
      <fieldset className="mt-2 flex flex-wrap gap-2">
        <legend className="sr-only">Periods for {entry.schedule.name}</legend>
        {entry.periods.map((period) => (
          <label key={period} className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
            <input type="checkbox" checked={chosen.includes(period)} onChange={() => toggle(period)} />
            {formatDate(period)}
          </label>
        ))}
      </fieldset>
      <Button size="sm" className="mt-3" onClick={apply} disabled={busy}>
        {busy ? "Working…" : chosen.length ? `Make ${chosen.length} draft${chosen.length === 1 ? "" : "s"}, skip the rest` : "Skip all of these"}
      </Button>
    </div>
  );
}

export default function RecurringInvoices() {
  const { user } = useAuth();
  const lookups = useLookups();
  const { toast } = useToast();
  const { state, recheck } = useMigrationReady(user?.id, RECURRING_MIGRATION);
  const [schedules, setSchedules] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = async ({ run = false } = {}) => {
    setLoading(true);
    setLoadError("");
    try {
      // Opening the page also makes any one draft that has come due.
      if (run) await runRecurring().catch((error) => console.warn("Recurring run failed:", error?.message || error));
      const [rows, invoiceResult] = await Promise.all([
        db.entities.RecurringInvoice.list("-created_date", 500),
        db.entities.Invoice.filter({ status: "draft" }),
      ]);
      setSchedules(rows || []);
      setDrafts((invoiceResult?.items || []).filter(isRecurringDraft));
    } catch (error) {
      console.error("Recurring invoices load failed:", error);
      setLoadError(error?.message || "Recurring invoices could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (state === "ready") load({ run: true }); }, [state]);

  const change = async (schedule, patch, done) => {
    if (busyId) return;
    setBusyId(schedule.id);
    try {
      await db.entities.RecurringInvoice.update(schedule.id, patch);
      toast({ title: done });
      await load();
    } catch (error) {
      toast({ title: "Could not change the schedule", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusyId("");
    }
  };

  const skipNext = async (schedule) => {
    const next = nextPeriod(schedule);
    if (!next) return;
    if (!(await confirmAction({
      title: `Skip ${formatDate(next)}?`,
      description: `No draft is made for ${schedule.name || "this schedule"} on ${formatDate(next)}. The one after is made as usual.`,
      confirmLabel: "Skip it",
    }))) return;
    await change(schedule, skipNextPatch(schedule), `${formatDate(next)} skipped`);
  };

  const remove = async (schedule) => {
    if (!(await confirmAction({
      title: `Delete the recurring invoice “${schedule.name || "Untitled"}”?`,
      description: "No more drafts are made from it. Drafts and invoices already made stay. This cannot be undone.",
      confirmLabel: "Delete schedule",
      destructive: true,
    }))) return;
    setBusyId(schedule.id);
    try {
      await db.entities.RecurringInvoice.delete(schedule.id);
      await load();
    } catch (error) {
      toast({ title: "Could not delete it", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusyId("");
    }
  };

  const header = (
    <PageHeader
      title="Recurring invoices"
      description="Each period makes a draft invoice for you to check. Nothing is sent or emailed on its own."
      action={state === "ready" ? <Button asChild><Link to="/recurring-invoices/new"><Plus className="mr-2 h-4 w-4" aria-hidden="true" />New recurring invoice</Link></Button> : null}
    />
  );
  if (state !== "ready") return <div>{header}<NotReadyPanel state={state} onRecheck={recheck} /></div>;

  const today = todayISO();
  const review = schedules.map((schedule) => ({ schedule, ...scheduleAction(schedule, today) })).filter((entry) => entry.action === "review");

  return (
    <div>
      {header}
      {drafts.length > 0 && (
        <Link to="/invoices?filter=recurring_drafts" className="mb-4 flex min-h-11 items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm hover:bg-muted">
          <FileText className="h-4 w-4" aria-hidden="true" />
          {drafts.length} recurring draft{drafts.length === 1 ? "" : "s"} ready to check
        </Link>
      )}
      {review.length > 0 && (
        <section aria-labelledby="missed-heading" className="mb-6 space-y-3 rounded-xl border border-amber-300 bg-amber-50/60 p-4 dark:border-amber-700 dark:bg-amber-950/30">
          <h2 id="missed-heading" className="flex items-center gap-2 font-heading text-base font-semibold"><AlertTriangle className="h-4 w-4" aria-hidden="true" />Periods to choose</h2>
          {review.map((entry) => <MissedPeriods key={entry.schedule.id} entry={entry} client={lookups.clientMap?.[entry.schedule.client_id]} onDone={() => load()} />)}
        </section>
      )}
      {loading ? <ListSkeleton rows={4} label="Loading recurring invoices" />
        : loadError ? <LoadErrorPanel what="recurring invoices" onRetry={() => load()} />
          : schedules.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <CalendarClock className="mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-muted-foreground">No recurring invoices yet. Start one from an invoice template or an existing invoice.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {schedules.map((schedule) => {
                const client = lookups.clientMap?.[schedule.client_id];
                const total = invoiceTotals({ items: schedule.items || [], discount_percent: schedule.discount_percent, tax_enabled: schedule.tax_enabled, tax_type: schedule.tax_type, tax_rate: schedule.tax_rate }).total;
                const next = nextPeriod(schedule);
                const paused = schedule.status === "paused";
                const ended = !next;
                const count = drafts.filter((draft) => draft.recurring_id === schedule.id).length;
                return (
                  <li key={schedule.id} className="rounded-xl border bg-card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium">{schedule.name || "Untitled"} <Badge variant={paused || ended ? "secondary" : "default"} className="ml-1">{ended ? "Ended" : paused ? "Paused" : "Active"}</Badge></p>
                        <p className="text-sm text-muted-foreground">{client ? client.company_name || client.name : "No client"} · {formatCurrency(total, schedule.currency)} · {repeatLabel(schedule)}</p>
                        <p className="text-sm">{ended ? "No more periods." : paused ? `Paused. Next period: ${formatDate(next)}` : `Next draft: ${formatDate(next)}`}{count ? ` · ${count} draft${count === 1 ? "" : "s"} waiting` : ""}</p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <Button asChild size="sm" variant="outline"><Link to={`/recurring-invoices/${schedule.id}`}><Pencil className="mr-1 h-4 w-4" aria-hidden="true" />Edit</Link></Button>
                        {!ended && (paused
                          ? <Button size="sm" variant="outline" disabled={Boolean(busyId)} onClick={() => change(schedule, resumePatch(), "Resumed. Periods from the pause are listed for you to choose.")}><Play className="mr-1 h-4 w-4" aria-hidden="true" />Resume</Button>
                          : <Button size="sm" variant="outline" disabled={Boolean(busyId)} onClick={() => change(schedule, pausePatch(), "Paused. No drafts are made until you resume.")}><Pause className="mr-1 h-4 w-4" aria-hidden="true" />Pause</Button>)}
                        {!ended && <Button size="sm" variant="outline" disabled={Boolean(busyId)} onClick={() => skipNext(schedule)}><SkipForward className="mr-1 h-4 w-4" aria-hidden="true" />Skip next</Button>}
                        <Button size="sm" variant="ghost" className="text-destructive" disabled={Boolean(busyId)} onClick={() => remove(schedule)} aria-label={`Delete ${schedule.name || "schedule"}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
    </div>
  );
}
