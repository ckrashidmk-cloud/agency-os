import { db } from "@/lib/dataClient";
import React, { useEffect, useState, useRef } from "react";


import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Timer, Play, Square, Plus, Clock, DollarSign, ListChecks } from "lucide-react";
import { formatDuration, formatDate, todayISO, nowISO } from "@/lib/format";
import { taskClientId } from "@/lib/taskClient";
import { ActionErrorAlert, LongTimerNotice, actionErrorMessage } from "@/components/TimerNotices";
import { useSearchParams } from "react-router-dom";
import { isLongRunningTimer } from "@/lib/attention";
import StopTimerDialog from "@/components/time/StopTimerDialog";
import { TIMER_STOPPED_EVENT, describeDurationEdit, isForgottenTimer, isRunning, lastDurationEdit } from "@/lib/forgottenTimer";
import EditHoursDialog from "@/components/time/EditHoursDialog";
import { isInvoicedTime, isUnbilledTime, needsTimeCheck } from "@/lib/invoicedTime";



export default function TimeTracking() {
  const { user } = useAuth();
  const lookups = useLookups();
  const [logs, setLogs] = useState([]);
  // ?running=long (from the Dashboard) shows only timers running over 4 hours.
  const [searchParams, setSearchParams] = useSearchParams();
  const longOnly = searchParams.get("running") === "long";
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeLog, setActiveLog] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef(null);
  const [actionError, setActionError] = useState("");
  const [stopping, setStopping] = useState(false);
  const [manualError, setManualError] = useState("");
  const [manualSaving, setManualSaving] = useState(false);

  // new timer form
  const [timerTask, setTimerTask] = useState("");
  const [timerBillable, setTimerBillable] = useState(true);

  // manual entry dialog
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState({
    task_id: "", date: todayISO(), hours: "", billable: true, description: "",
  });

  const load = async () => {
    setLoading(true);
    try {
      const [allLogs, myTasks] = await Promise.all([
        db.entities.TimeLog.list("-created_date"),
        db.entities.Task.list("-created_date"),
      ]);
      setLogs(allLogs);
      setTasks(myTasks.filter((t) => t.assigned_to === user?.id || user?.role === "admin"));
      const running = allLogs.find((l) => l.user_id === user?.id && l.start_time && !l.end_time);
      setActiveLog(running || null);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);
  const [stopLong, setStopLong] = useState(false);
  const [editingHours, setEditingHours] = useState(null);
  // Stopped from "Are you still working?" on another part of the app.
  useEffect(() => {
    const reload = () => load();
    window.addEventListener(TIMER_STOPPED_EVENT, reload);
    return () => window.removeEventListener(TIMER_STOPPED_EVENT, reload);
  }, []);

  // tick
  useEffect(() => {
    if (activeLog) {
      const update = () => {
        const mins = (Date.now() - new Date(activeLog.start_time).getTime()) / 60000;
        setElapsed(Math.floor(mins));
      };
      update();
      timerRef.current = setInterval(update, 1000);
      return () => clearInterval(timerRef.current);
    } else {
      setElapsed(0);
    }
  }, [activeLog]);

  const startTimer = async () => {
    if (!timerTask) return;
    setActionError("");
    try {
      const created = await db.entities.TimeLog.create({
        task_id: timerTask,
        user_id: user.id,
        start_time: nowISO(),
        is_billable: timerBillable,
        date: todayISO(),
        description: "",
      });
      setActiveLog(created);
      setTimerTask("");
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage("start the timer", e, "Nothing is being tracked yet; try again."));
    }
  };

  const stopTimer = async () => {
    if (!activeLog || stopping) return;
    // A timer that ran 8 hours or more asks for the real time first.
    if (isForgottenTimer(activeLog)) { setStopLong(true); return; }
    setStopping(true);
    setActionError("");
    try {
      const end = nowISO();
      const duration = Math.max(1, Math.round((new Date(end) - new Date(activeLog.start_time)) / 60000));
      await db.entities.TimeLog.update(activeLog.id, {
        end_time: end,
        duration_minutes: duration,
      });
      setActiveLog(null);
      load();
    } catch (e) {
      console.error(e);
      // The timer stays on screen and keeps running.
      setActionError(actionErrorMessage("stop the timer", e, "It is still running, so try again."));
    } finally {
      setStopping(false);
    }
  };

  const saveManual = async () => {
    if (!manual.task_id || !manual.hours || manualSaving) return;
    setManualSaving(true);
    setManualError("");
    try {
      const minutes = Math.round(Number(manual.hours) * 60);
      const start = new Date(manual.date + "T09:00:00").toISOString();
      const end = new Date(new Date(manual.date + "T09:00:00").getTime() + minutes * 60000).toISOString();
      await db.entities.TimeLog.create({
        task_id: manual.task_id,
        user_id: user.id,
        start_time: start,
        end_time: end,
        duration_minutes: minutes,
        is_billable: manual.billable,
        date: manual.date,
        description: manual.description,
      });
      setManualOpen(false);
      setManual({ task_id: "", date: todayISO(), hours: "", billable: true, description: "" });
      load();
    } catch (e) {
      console.error(e);
      // The dialog stays open with what was typed.
      setManualError(actionErrorMessage("save this time entry", e));
    } finally {
      setManualSaving(false);
    }
  };

  const deleteLog = async (id) => {
    setActionError("");
    try {
      await db.entities.TimeLog.delete(id);
      load();
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage("delete the time entry", e, "It has not been removed."));
    }
  };

  // Admins only: for time billed before invoices recorded it. Nothing is guessed.
  const setAlreadyInvoiced = async (log, value) => {
    setActionError("");
    try {
      await db.entities.TimeLog.update(log.id, { already_invoiced: value ? true : undefined }, { base: log });
      load();
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage(value ? "mark the time as already invoiced" : "undo already invoiced", e, "Nothing was changed."));
    }
  };

  const myLogs = logs.filter((l) => user?.role === "admin" || l.user_id === user?.id);
  const totalMinutes = myLogs.reduce((s, l) => s + (l.duration_minutes || 0), 0);
  const billableMinutes = myLogs.filter((l) => l.is_billable).reduce((s, l) => s + (l.duration_minutes || 0), 0);
  const todayLogs = myLogs.filter((l) => l.date === todayISO());
  const todayMinutes = todayLogs.reduce((s, l) => s + (l.duration_minutes || 0), 0);
  const taskMap = Object.fromEntries(tasks.map((task) => [task.id, task]));
  const activeTask = activeLog ? taskMap[activeLog.task_id] : null;
  const activeProject = activeTask ? lookups.projectMap[activeTask.project_id] : null;
  // Time entries take their client from the task: its own client first, then its project's.
  const activeClient = lookups.clientMap[taskClientId(activeTask, lookups.projectMap)] || null;

  return (
    <div>
      <PageHeader
        title="Time Tracking"
        description="Log billable and non-billable time on tasks"
        action={<Button variant="outline" onClick={() => setManualOpen(true)}><Plus className="mr-2 h-4 w-4" /> Manual Entry</Button>}
      />

      <ActionErrorAlert message={actionError} onDismiss={() => setActionError("")} />

      <SummaryRow label="Time summary" focusable className="mb-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Today" value={formatDuration(todayMinutes)} icon={Clock} tone="primary" />
        <StatCard label="Total Hours" value={formatDuration(totalMinutes)} icon={Timer} />
        <StatCard label="Billable" value={formatDuration(billableMinutes)} icon={DollarSign} tone="success" />
        <StatCard label="Entries" value={myLogs.length} icon={ListChecks} />
      </SummaryRow>

      {/* Active timer */}
      <div className="mb-6 rounded-xl border p-5">
        {activeLog ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Currently tracking</p>
              <p className="font-heading text-2xl font-bold tabular-nums">{formatDuration(elapsed)}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {activeClient?.company_name || "No client"} · {activeProject?.name || "No project"} · {activeTask?.title || "Task"}
                {activeLog.is_billable && <span className="ml-2 text-xs font-medium text-emerald-600">Billable</span>}
              </p>
            </div>
            <Button size="lg" variant="destructive" onClick={stopTimer} disabled={stopping}>
              <Square className="mr-2 h-4 w-4" /> {stopping ? "Stopping…" : "Stop Timer"}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label>Select a task to start tracking</Label>
              <Select value={timerTask} onValueChange={setTimerTask}>
                <SelectTrigger><SelectValue placeholder="Choose task" /></SelectTrigger>
                <SelectContent>
                  {tasks.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {[lookups.clientMap[taskClientId(t, lookups.projectMap)]?.company_name, lookups.projectMap[t.project_id]?.name, t.title].filter(Boolean).join(" · ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={timerBillable} onCheckedChange={setTimerBillable} id="billable" />
              <Label htmlFor="billable" className="text-sm">Billable</Label>
            </div>
            <Button size="lg" onClick={startTimer} disabled={!timerTask}>
              <Play className="mr-2 h-4 w-4" /> Start Timer
            </Button>
          </div>
        )}
        {activeLog && <LongTimerNotice elapsedMinutes={elapsed} onStop={stopTimer} stopping={stopping} />}
        <EditHoursDialog log={editingHours} open={Boolean(editingHours)} onOpenChange={(open) => !open && setEditingHours(null)} onSaved={load} by={user?.full_name || user?.email || user?.id} taskTitle={taskMap[editingHours?.task_id]?.title || ""} />
        <StopTimerDialog log={activeLog} taskTitle={taskMap[activeLog?.task_id]?.title || ""} open={stopLong && Boolean(activeLog)} onOpenChange={setStopLong} onStopped={() => { setActiveLog(null); load(); }} />
      </div>

      {/* Recent logs */}
      {longOnly && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex min-h-9 items-center rounded-full border bg-card px-3">Timers running over 4 hours</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSearchParams({})}>Show all entries</Button>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-3 text-left font-medium">Date</th>
              <th className="px-4 py-3 text-left font-medium">Task</th>
              <th className="px-4 py-3 text-left font-medium">User</th>
              <th className="px-4 py-3 text-left font-medium">Duration</th>
              <th className="px-4 py-3 text-left font-medium">Type</th>
              <th className="px-4 py-3 text-left font-medium">Note</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {(longOnly ? myLogs.filter((l) => isLongRunningTimer(l)) : myLogs).slice(0, 50).map((l) => (
              <tr key={l.id} className="border-t">
                <td className="px-4 py-3 text-muted-foreground">{formatDate(l.date)}</td>
                <td className="px-4 py-3">
                  {taskMap[l.task_id]?.title || "—"}
                  {(() => {
                    const project = lookups.projectMap[taskMap[l.task_id]?.project_id];
                    const client = lookups.clientMap[taskClientId(taskMap[l.task_id], lookups.projectMap)];
                    return (client || project) ? (
                      <p className="text-xs text-muted-foreground">
                        {[client?.company_name, project?.name].filter(Boolean).join(" · ")}
                      </p>
                    ) : null;
                  })()}
                </td>
                <td className="px-4 py-3 text-muted-foreground">{lookups.userMap[l.user_id]?.full_name || "—"}</td>
                <td className="px-4 py-3 font-medium">
                  {l.end_time ? formatDuration(l.duration_minutes) : "running…"}
                  {needsTimeCheck(l) && <span className="mt-1 block w-fit rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">Check time</span>}
                  {lastDurationEdit(l) && <span className="mt-1 block max-w-[220px] text-xs font-normal text-muted-foreground">Edited. {describeDurationEdit(lastDurationEdit(l))}</span>}
                  {l.timer_note && <span className="mt-1 block max-w-[220px] text-xs font-normal text-muted-foreground">{l.timer_note}</span>}
                </td>
                <td className="px-4 py-3">
                  <span className={l.is_billable ? "text-xs font-medium text-emerald-600" : "text-xs font-medium text-muted-foreground"}>
                    {l.is_billable ? "Billable" : "Non-billable"}
                  </span>
                  {isInvoicedTime(l) && <span className="block text-xs text-muted-foreground">{l.invoice_id ? "On an invoice" : "Already invoiced"}</span>}
                </td>
                <td className="px-4 py-3 text-muted-foreground">{l.description || "—"}</td>
                <td className="px-4 py-3 text-right">
                  <span className="inline-flex flex-wrap justify-end gap-x-3 gap-y-1">
                    {user?.role === "admin" && !isRunning(l) && !isInvoicedTime(l) && (
                      <button type="button" onClick={() => setEditingHours(l)} className="min-h-11 text-xs font-medium hover:underline" aria-label={`Change hours for ${taskMap[l.task_id]?.title || "this entry"}`}>Change hours</button>
                    )}
                    {user?.role === "admin" && isUnbilledTime(l) && (
                      <button type="button" onClick={() => setAlreadyInvoiced(l, true)} className="min-h-11 text-xs font-medium hover:underline">Mark as already invoiced</button>
                    )}
                    {user?.role === "admin" && l.already_invoiced && !l.invoice_id && (
                      <button type="button" onClick={() => setAlreadyInvoiced(l, false)} className="min-h-11 text-xs font-medium hover:underline">Undo already invoiced</button>
                    )}
                    {l.end_time && user?.role === "admin" && (
                      <button onClick={() => deleteLog(l.id)} className="min-h-11 text-xs text-rose-500 hover:underline">Delete</button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
            {myLogs.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No time entries yet</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={manualOpen} onOpenChange={(open) => { setManualOpen(open); if (!open) setManualError(""); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Manual Time Entry</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Task</Label>
              <Select value={manual.task_id} onValueChange={(v) => setManual((m) => ({ ...m, task_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose task" /></SelectTrigger>
                <SelectContent>
                  {tasks.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {[lookups.clientMap[taskClientId(t, lookups.projectMap)]?.company_name, lookups.projectMap[t.project_id]?.name, t.title].filter(Boolean).join(" · ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Date</Label>
                <Input type="date" value={manual.date} onChange={(e) => setManual((m) => ({ ...m, date: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>Hours</Label>
                <Input type="number" step="0.25" value={manual.hours} onChange={(e) => setManual((m) => ({ ...m, hours: e.target.value }))} placeholder="1.5" />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={manual.billable} onCheckedChange={(v) => setManual((m) => ({ ...m, billable: v }))} id="m-billable" />
              <Label htmlFor="m-billable" className="text-sm">Billable time</Label>
            </div>
            <div className="space-y-2">
              <Label>Note</Label>
              <Textarea rows={2} value={manual.description} onChange={(e) => setManual((m) => ({ ...m, description: e.target.value }))} placeholder="What did you work on" />
            </div>
          </div>
          {manualError && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{manualError}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setManualOpen(false)}>Cancel</Button>
            <Button onClick={saveManual} disabled={!manual.task_id || !manual.hours || manualSaving}>{manualSaving ? "Saving…" : "Save Entry"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}