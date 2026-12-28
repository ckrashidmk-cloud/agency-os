// Admins: who is working on what now, from the running timers. A timer left running
// 8 hours or more can be stopped by an admin, with a reason; an admin never starts one.
import React, { useCallback, useEffect, useState } from "react";
import { Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { requireSupabase } from "@/lib/supabaseClient";
import { db } from "@/lib/dataClient";
import { formatDuration } from "@/lib/format";
import { TIMER_STOPPED_EVENT, isForgottenTimer, isRunning, runningMinutes, toLocalInput } from "@/lib/forgottenTimer";
import { announceTimerChanged, stopTimer } from "@/lib/timerService";

/** Every running timer: one small query. */
export async function loadRunningTimers() {
  const { data, error } = await requireSupabase()
    .from("agency_records")
    .select("record_id,payload")
    .eq("entity", "TimeLog")
    .is("payload->>end_time", null);
  if (error) throw error;
  return (data || []).map((row) => ({ ...row.payload, id: row.record_id })).filter(isRunning);
}

export default function WorkingNow({ people = [] }) {
  const [running, setRunning] = useState([]);
  const [titles, setTitles] = useState({});
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(null);
  const [reason, setReason] = useState("");
  const [end, setEnd] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");

  const load = useCallback(async () => {
    try {
      const logs = await loadRunningTimers();
      setRunning(logs);
      setError("");
      const ids = [...new Set(logs.map((log) => log.task_id).filter(Boolean))];
      const found = await Promise.all(ids.map((id) => Promise.resolve(db.entities.Task.get(id)).catch(() => null)));
      setTitles(Object.fromEntries(ids.map((id, index) => [id, found[index]?.title || "a deleted task"])));
    } catch (loadError) {
      setError(`Could not read who is working now. (${loadError?.message || "Unknown error"})`);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    window.addEventListener(TIMER_STOPPED_EVENT, load);
    const back = () => { if (document.visibilityState !== "hidden") load(); };
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener(TIMER_STOPPED_EVENT, load); document.removeEventListener("visibilitychange", back); };
  }, [load]);

  const byPerson = Object.fromEntries(running.map((log) => [log.user_id, log]));
  const name = (person) => person.full_name || person.email || "Unnamed";

  const stop = async () => {
    if (saving || !stopping) return;
    if (!reason.trim()) { setProblem("Give a reason for stopping this timer."); return; }
    const realEnd = end ? new Date(end) : null;
    if (realEnd && (Number.isNaN(realEnd.getTime()) || realEnd <= new Date(stopping.log.start_time) || realEnd > new Date())) { setProblem("The end time must be after the start and not in the future."); return; }
    setSaving(true);
    setProblem("");
    try {
      await stopTimer(stopping.log, { realEnd: realEnd ? realEnd.toISOString() : null, reason: reason.trim() });
      announceTimerChanged(stopping.log.id);
      setStopping(null);
      load();
    } catch (stopError) {
      setProblem(`Could not stop the timer. It is still running. (${stopError?.message || "Unknown error"})`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="working-now" className="rounded-xl border bg-card p-4">
      <h2 id="working-now" className="flex items-center gap-2 text-base font-semibold"><Timer className="h-4 w-4" aria-hidden="true" />Working now</h2>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <ul className="mt-3 divide-y">
        {people.map((person) => {
          const log = byPerson[person.id];
          return (
            <li key={person.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <span className="min-w-0 font-medium">{name(person)}</span>
              {log ? (
                <span className="min-w-0 flex-1 break-words text-muted-foreground">
                  Working on <span className="text-foreground">{titles[log.task_id] || "…"}</span> · {formatDuration(runningMinutes(log))}
                  {isForgottenTimer(log) && <span className="ml-2 font-medium text-amber-700 dark:text-amber-300">Over 8 hours</span>}
                </span>
              ) : <span className="min-w-0 flex-1 text-muted-foreground">Not working on a task</span>}
              {log && isForgottenTimer(log) && (
                <Button type="button" size="sm" variant="outline" className="h-9" onClick={() => { setStopping({ log, person }); setReason(""); setEnd(""); setProblem(""); }}>Stop timer</Button>
              )}
            </li>
          );
        })}
      </ul>
      <Dialog open={Boolean(stopping)} onOpenChange={(open) => { if (!open && !saving) setStopping(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Stop {stopping ? name(stopping.person) : ""}&apos;s timer?</DialogTitle>
            <DialogDescription>
              {stopping && `On ${titles[stopping.log.task_id] || "a task"}, running for ${formatDuration(runningMinutes(stopping.log))}. The reason is kept with the entry.`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="admin-stop-reason">Reason</Label>
              <Textarea id="admin-stop-reason" rows={2} maxLength={500} value={reason} onChange={(event) => { setReason(event.target.value); setProblem(""); }} placeholder="Left running overnight" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="admin-stop-end">Real end time (optional)</Label>
              <Input id="admin-stop-end" type="datetime-local" className="h-11" min={stopping ? toLocalInput(new Date(stopping.log.start_time)) : undefined} max={toLocalInput(new Date())} value={end} onChange={(event) => setEnd(event.target.value)} />
              <p className="text-xs text-muted-foreground">Left empty, it stops now.</p>
            </div>
            {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setStopping(null)} disabled={saving}>Cancel</Button>
            <Button type="button" onClick={stop} disabled={saving}>{saving ? "Stopping…" : "Stop timer"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
