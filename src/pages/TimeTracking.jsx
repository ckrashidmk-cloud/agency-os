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
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";

import { Timer, Play, Square, Plus, Clock, DollarSign, ListChecks } from "lucide-react";
import { formatDuration, formatDate, todayISO } from "@/lib/format";
import { taskClientId } from "@/lib/taskClient";
import { ActionErrorAlert, LongTimerNotice, actionErrorMessage } from "@/components/TimerNotices";
import { useSearchParams } from "react-router-dom";
import { isLongRunningTimer } from "@/lib/attention";
import { useTimerControls } from "@/components/time/useTimerControls";
import { TIMER_STOPPED_EVENT, isRunning, lastDurationEdit } from "@/lib/forgottenTimer";
import TimeEntryDialog from "@/components/time/TimeEntryDialog";
import { useIsPhone } from "@/components/RowActions";
import { describeHistory } from "@/lib/timeEntry";
import { startsBillable } from "@/lib/ownCompany";
import { isInvoicedTime, isUnbilledTime, needsTimeCheck } from "@/lib/invoicedTime";



export default function TimeTracking() {
  const { user } = useAuth();
  const lookups = useLookups();
  const [logs, setLogs] = useState([]);
  // ?running=long (from the Dashboard) shows only timers running over 4 hours.
  const [searchParams, setSearchParams] = useSearchParams();
  const longOnly = searchParams.get("running") === "long";
  const [tasks, setTasks] = useState([]);
  // Every task this person can see, for names: their own time may be on a task no longer assigned to them.
  const [allTasks, setAllTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeLog, setActiveLog] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef(null);
  const [actionError, setActionError] = useState("");

  // new timer form
  const [timerTask, setTimerTask] = useState("");
  const [timerBillable, setTimerBillable] = useState(true);
  const [taskSearch, setTaskSearch] = useState("");


  const load = async () => {
    setLoading(true);
    try {
      const [allLogs, myTasks] = await Promise.all([
        db.entities.TimeLog.list("-created_date"),
        db.entities.Task.list("-created_date"),
      ]);
      setLogs(allLogs);
      setAllTasks(myTasks);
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
  const [entryDialog, setEntryDialog] = useState({ open: false, log: null });
  // Admins see which invoice holds invoiced time (staff cannot read invoices).
  const [invoiceNames, setInvoiceNames] = useState({});
  useEffect(() => {
    if (user?.role !== "admin") return undefined;
    let active = true;
    Promise.resolve().then(() => db.entities.Invoice.list("-created_date", 5000))
      .then((invoices) => { if (active) setInvoiceNames(Object.fromEntries((invoices || []).map((invoice) => [invoice.id, invoice.invoice_number || "(draft)"]))); })
      .catch(() => {});
    return () => { active = false; };
  }, [user?.role]);
  const phone = useIsPhone();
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

  const timer = useTimerControls({
    user,
    activeLog,
    setActiveLog,
    reload: load,
    taskTitle: (id) => allTasks.find((task) => task.id === id)?.title || "",
    taskFor: (id) => allTasks.find((task) => task.id === id),
    userMap: lookups.userMap,
  });
  const stopping = timer.busy === "stop";
  // Pressing Start while another timer runs asks to switch.
  const startTimer = () => {
    if (!timerTask) return;
    timer.start({ task_id: timerTask, is_billable: timerBillable });
    setTimerTask("");
    setTaskSearch("");
  };
  const stopTimer = timer.stop;

  // The timer's task list: open tasks only; Done tasks show up only when searched for.
  const pickerLabel = (t) => [lookups.clientMap[taskClientId(t, lookups.projectMap)]?.company_name, lookups.projectMap[t.project_id]?.name, t.title].filter(Boolean).join(" · ");
  const searchText = taskSearch.trim().toLowerCase();
  const pickerTasks = tasks.filter((t) => (
    t.id === timerTask
    || (searchText ? pickerLabel(t).toLowerCase().includes(searchText) : t.status !== "done")
  ));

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
  const taskMap = Object.fromEntries(allTasks.map((task) => [task.id, task]));
  const activeTask = activeLog ? taskMap[activeLog.task_id] : null;
  const activeProject = activeTask ? lookups.projectMap[activeTask.project_id] : null;
  // Time entries take their client from the task: its own client first, then its project's.
  const activeClient = lookups.clientMap[taskClientId(activeTask, lookups.projectMap)] || null;

  const isAdmin = user?.role === "admin";
  const shownLogs = (longOnly ? myLogs.filter((l) => isLongRunningTimer(l)) : myLogs).slice(0, 50);
  const billableLookups = { taskMap, projectMap: lookups.projectMap, clientMap: lookups.clientMap };
  // Admins add time for anyone on the team (not customers).
  const team = (lookups.users || []).filter((person) => person.role !== "customer" && person.status !== "inactive");
  const staffChoices = user && !team.some((person) => person.id === user.id) ? [user, ...team] : team;
  const taskLabel = (t) => [lookups.clientMap[taskClientId(t, lookups.projectMap)]?.company_name, lookups.projectMap[t.project_id]?.name, t.title].filter(Boolean).join(" · ");
  const placeOf = (l) => {
    const project = lookups.projectMap[taskMap[l.task_id]?.project_id];
    const client = lookups.clientMap[taskClientId(taskMap[l.task_id], lookups.projectMap)];
    return [client?.company_name, project?.name].filter(Boolean).join(" · ");
  };
  const invoiceLabel = (l) => (l.invoice_id ? `On invoice ${invoiceNames[l.invoice_id] || ""}`.trim() : "Marked as already invoiced");
  const lastEdit = (l) => lastDurationEdit(l);
  const entryNotes = (l) => (
    <>
      {needsTimeCheck(l) && <span className="mt-1 block w-fit rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">Check time</span>}
      {lastEdit(l) && <span className="mt-1 block max-w-[240px] break-words text-xs font-normal text-muted-foreground">Edited. {describeHistory(lastEdit(l), { taskName: (id) => taskMap[id]?.title || "a task", userName: (id) => lookups.userMap[id]?.full_name || "someone" })}</span>}
      {l.timer_note && <span className="mt-1 block max-w-[240px] break-words text-xs font-normal text-muted-foreground">{l.timer_note}</span>}
      {isInvoicedTime(l) && <span className="mt-1 block text-xs font-normal text-muted-foreground">{invoiceLabel(l)}</span>}
    </>
  );
  // Admins edit any finished entry, staff their own; never invoiced or running time.
  const canEdit = (l) => !isRunning(l) && !isInvoicedTime(l) && (isAdmin || l.user_id === user?.id);

  // ?edit=<id> (from Reports: "Check time"): open that entry's Edit form once the list has loaded.
  const editId = searchParams.get("edit");
  useEffect(() => {
    if (!editId || loading) return;
    const next = new URLSearchParams(searchParams);
    next.delete("edit");
    setSearchParams(next, { replace: true });
    const log = logs.find((item) => item.id === editId);
    if (log && canEdit(log)) setEntryDialog({ open: true, log });
    else setActionError(log ? (isInvoicedTime(log) ? "This time is invoiced, so it cannot be edited." : "This entry cannot be edited now.") : "That time entry was not found, or you cannot see it.");
  }, [editId, loading]);
  const entryActions = (l) => (
    <span className="inline-flex flex-wrap justify-end gap-x-3 gap-y-1">
      {canEdit(l) && (
        <button type="button" onClick={() => setEntryDialog({ open: true, log: l })} className="min-h-11 text-xs font-medium hover:underline" aria-label={`Edit time entry for ${taskMap[l.task_id]?.title || "this task"}`}>Edit</button>
      )}
      {isRunning(l) && l.user_id === user?.id && <span className="inline-flex min-h-11 items-center text-xs text-muted-foreground">Stop the timer to edit it</span>}
      {isAdmin && isUnbilledTime(l) && (
        <button type="button" onClick={() => setAlreadyInvoiced(l, true)} className="min-h-11 text-xs font-medium hover:underline">Mark as already invoiced</button>
      )}
      {isAdmin && l.already_invoiced && !l.invoice_id && (
        <button type="button" onClick={() => setAlreadyInvoiced(l, false)} className="min-h-11 text-xs font-medium hover:underline">Undo already invoiced</button>
      )}
      {l.end_time && isAdmin && (
        <button onClick={() => deleteLog(l.id)} className="min-h-11 text-xs text-rose-500 hover:underline">Delete</button>
      )}
    </span>
  );

  return (
    <div>
      <PageHeader
        title="Time Tracking"
        description="Log billable and non-billable time on tasks"
        action={<Button variant="outline" onClick={() => setEntryDialog({ open: true, log: null })}><Plus className="mr-2 h-4 w-4" /> Manual Entry</Button>}
      />

      <ActionErrorAlert message={actionError} onDismiss={() => setActionError("")} />
      {timer.notices}
      {timer.dialogs}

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
        ) : null}
        {/* The same picker while a timer runs: Start then asks to switch. */}
        <div className={activeLog ? "mt-4 border-t pt-4" : ""}>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label>{activeLog ? "Switch to another task" : "Select a task to start tracking"}</Label>
              <Input
                type="search"
                value={taskSearch}
                onChange={(event) => setTaskSearch(event.target.value)}
                placeholder="Search tasks (finished ones show only when searched)"
                aria-label="Search tasks"
              />
              <Select value={timerTask} onValueChange={(taskId) => { setTimerTask(taskId); setTimerBillable(startsBillable(taskId, billableLookups)); }}>
                <SelectTrigger><SelectValue placeholder="Choose task" /></SelectTrigger>
                <SelectContent>
                  {pickerTasks.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {pickerLabel(t)}{t.status === "done" ? " (Done)" : ""}
                    </SelectItem>
                  ))}
                  {!pickerTasks.length && <p className="px-2 py-1.5 text-sm text-muted-foreground">{taskSearch.trim() ? "No task matches the search." : "No open tasks. Search to find a finished one."}</p>}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={timerBillable} onCheckedChange={setTimerBillable} id="billable" />
              <Label htmlFor="billable" className="text-sm">Billable</Label>
            </div>
            <Button size="lg" variant={activeLog ? "outline" : "default"} onClick={startTimer} disabled={!timerTask || Boolean(timer.busy)}>
              <Play className="mr-2 h-4 w-4" /> {activeLog ? "Start" : "Start Timer"}
            </Button>
          </div>
        </div>
        {activeLog && <LongTimerNotice elapsedMinutes={elapsed} onStop={stopTimer} stopping={stopping} />}
      </div>

      {/* Recent logs */}
      {longOnly && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex min-h-9 items-center rounded-full border bg-card px-3">Timers running over 4 hours</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSearchParams({})}>Show all entries</Button>
        </div>
      )}
      {phone ? (
        <ul className="space-y-3" aria-label="Time entries">
          {shownLogs.map((l) => (
            <li key={l.id} className="min-w-0 rounded-xl border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words font-medium">{taskMap[l.task_id]?.title || "—"}</p>
                  {placeOf(l) && <p className="break-words text-xs text-muted-foreground">{placeOf(l)}</p>}
                </div>
                <p className="shrink-0 font-semibold">{l.end_time ? formatDuration(l.duration_minutes) : "running…"}</p>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDate(l.date)} · {lookups.userMap[l.user_id]?.full_name || "—"} · {l.is_billable ? "Billable" : "Non-billable"}
              </p>
              {entryNotes(l)}
              {l.description && <p className="mt-1 break-words text-sm text-muted-foreground">{l.description}</p>}
              <div className="mt-2">{entryActions(l)}</div>
            </li>
          ))}
          {myLogs.length === 0 && <li className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No time entries yet</li>}
        </ul>
      ) : (
      <div className="relative overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-3 text-left font-medium">Date</th>
              <th className="px-4 py-3 text-left font-medium">Task</th>
              <th className="px-4 py-3 text-left font-medium">User</th>
              <th className="px-4 py-3 text-left font-medium">Duration</th>
              <th className="px-4 py-3 text-left font-medium">Type</th>
              <th className="px-4 py-3 text-left font-medium">Note</th>
              <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {shownLogs.map((l) => (
              <tr key={l.id} className="border-t">
                <td className="px-4 py-3 text-muted-foreground">{formatDate(l.date)}</td>
                <td className="px-4 py-3">
                  {taskMap[l.task_id]?.title || "—"}
                  {placeOf(l) && <p className="text-xs text-muted-foreground">{placeOf(l)}</p>}
                </td>
                <td className="px-4 py-3 text-muted-foreground">{lookups.userMap[l.user_id]?.full_name || "—"}</td>
                <td className="px-4 py-3 font-medium">
                  {l.end_time ? formatDuration(l.duration_minutes) : "running…"}
                  {entryNotes(l)}
                </td>
                <td className="px-4 py-3">
                  <span className={l.is_billable ? "text-xs font-medium text-emerald-600" : "text-xs font-medium text-muted-foreground"}>
                    {l.is_billable ? "Billable" : "Non-billable"}
                  </span>
                </td>
                <td className="px-4 py-3 text-muted-foreground">{l.description || "—"}</td>
                <td className="px-4 py-3 text-right">{entryActions(l)}</td>
              </tr>
            ))}
            {myLogs.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No time entries yet</td></tr>
            )}
          </tbody>
        </table>
      </div>
      )}

      <TimeEntryDialog
        open={entryDialog.open}
        onOpenChange={(open) => setEntryDialog((current) => ({ ...current, open }))}
        log={entryDialog.log}
        logs={logs}
        tasks={tasks}
        users={staffChoices}
        isAdmin={isAdmin}
        currentUser={user}
        defaultBillable={(taskId) => startsBillable(taskId, billableLookups)}
        taskName={(id) => taskMap[id]?.title || "a task"}
        userName={(id) => lookups.userMap[id]?.full_name || "someone"}
        taskLabel={taskLabel}
        onSaved={load}
      />
    </div>
  );
}