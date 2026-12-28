import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { formatDate, formatDuration } from "@/lib/format";
import { hourlyRateFor, needsTimeCheck, timeIdsOnLines, timeLines, unbilledTimeFor } from "@/lib/invoicedTime";

/**
 * Admins add a client's unbilled time to an invoice: one line per task, with the
 * hours as the quantity. The entries are linked to the invoice when it is saved.
 * Running timers are never offered; entries over 12 hours say "Check time".
 */
export default function UnbilledTimePanel({ client, currency, workspaceCurrency, items = [], projectMap = {}, onAdd }) {
  const [state, setState] = useState({ loading: true, error: "", logs: [], taskMap: {} });
  const [chosen, setChosen] = useState([]);

  useEffect(() => {
    let active = true;
    Promise.all([db.entities.TimeLog.list("-start_time"), db.entities.Task.list()])
      .then(([logs, tasks]) => {
        if (!active) return;
        setState({ loading: false, error: "", logs: logs || [], taskMap: Object.fromEntries((tasks || []).map((task) => [task.id, task])) });
      })
      .catch((error) => { if (active) setState({ loading: false, error: error?.message || "Time could not be loaded.", logs: [], taskMap: {} }); });
    return () => { active = false; };
  }, []);

  const onLines = useMemo(() => new Set(timeIdsOnLines(items)), [items]);
  const available = useMemo(
    () => unbilledTimeFor(client?.id, state.logs, { taskMap: state.taskMap, projectMap }).filter((log) => !onLines.has(log.id)),
    [client?.id, state.logs, state.taskMap, projectMap, onLines],
  );
  // Forget choices that are no longer offered (added, or another client chosen).
  useEffect(() => { setChosen((ids) => ids.filter((id) => available.some((log) => log.id === id))); }, [available]);

  if (!client?.id) return null;
  const { rate, reason } = hourlyRateFor(client, currency, workspaceCurrency);
  const chosenLogs = available.filter((log) => chosen.includes(log.id));
  const toggle = (id) => setChosen((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  const add = () => {
    onAdd(timeLines(chosenLogs, { taskMap: state.taskMap, rate }));
    setChosen([]);
  };

  return (
    <section aria-label="Unbilled time for this client" className="grid gap-2 rounded-lg border border-dashed p-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Clock className="h-4 w-4" aria-hidden="true" />Unbilled time for this client</h3>
      {state.loading ? <p className="text-xs text-muted-foreground">Loading time…</p>
        : state.error ? <p role="alert" className="text-xs text-destructive">{state.error}</p>
          : !available.length ? <p className="text-xs text-muted-foreground">No unbilled billable time for this client.</p> : (
            <>
              <ul className="grid gap-1">
                {available.map((log) => (
                  <li key={log.id}>
                    <label className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2 text-sm hover:bg-muted/50">
                      <input type="checkbox" className="h-4 w-4" checked={chosen.includes(log.id)} onChange={() => toggle(log.id)} />
                      <span className="min-w-0 flex-1 break-words">{state.taskMap[log.task_id]?.title || "Time"}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(log.start_time || log.created_date)} · {formatDuration(log.duration_minutes)}</span>
                      {needsTimeCheck(log) && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />Check time
                        </span>
                      )}
                    </label>
                  </li>
                ))}
              </ul>
              {reason && <p className="text-xs text-amber-800 dark:text-amber-300">{reason}</p>}
              <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={!chosenLogs.length} onClick={add}>
                Add {chosenLogs.length || ""} {chosenLogs.length === 1 ? "entry" : "entries"} to invoice
              </Button>
              <p className="text-xs text-muted-foreground">They are marked as invoiced when you save. Removing the line, or cancelling the invoice, releases them.</p>
            </>
          )}
    </section>
  );
}

