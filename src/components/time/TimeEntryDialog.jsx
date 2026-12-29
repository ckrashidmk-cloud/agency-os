import React, { useState } from "react";
import { findOverlap, overlapMessage, timerError } from "@/lib/timerService";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { confirmAction } from "@/components/ConfirmDialog";
import { db } from "@/lib/dataClient";
import { formatDuration } from "@/lib/format";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { actionErrorMessage } from "@/components/TimerNotices";
import {
  CONFIRM_ENTRY_MINUTES, describeHistory, endsNextDay, entryChanges, entryForm, entryPatch, entryProblem,
  entryTimes, historyEntry, keepUnchangedTimes, needsReason, withHoursChanged, withTimesChanged,
} from "@/lib/timeEntry";

/**
 * Add a time entry, or edit a finished one that is not invoiced.
 * Admins choose the staff member; staff always add and edit their own.
 * A reason is asked when the hours, date, task or staff member changes, and each
 * edit is added to the entry's history (who, when, old and new value, reason).
 */
export default function TimeEntryDialog({
  open, onOpenChange, log = null, tasks = [], users = [], isAdmin = false, currentUser, logs = [],
  defaultBillable = () => true, taskName = (id) => id, userName = (id) => id, taskLabel = (task) => task.title || "Untitled task", onSaved,
}) {
  const [form, setForm] = useState(() => entryForm(null, { userId: currentUser?.id }));
  // The form as it opened: for an old entry with no start time, to see if the times were touched.
  const [opened, setOpened] = useState(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = Boolean(log?.id);

  // Filled when it opens or another entry is chosen, never while typing.
  useFillOnOpen(open, log?.id || "new", () => {
    const filled = entryForm(log, { userId: currentUser?.id });
    setForm(filled);
    setOpened(filled);
    setReason("");
    setError("");
  });

  const set = (changes, sync) => {
    setError("");
    setForm((current) => {
      const next = { ...current, ...changes };
      return sync ? sync(next) : next;
    });
  };
  const chooseTask = (taskId) => set(editing ? { task_id: taskId } : { task_id: taskId, billable: defaultBillable(taskId) });

  // An old entry with only a date and hours: its start was never recorded. The form
  // suggests times, but they are saved only if the date, start, end or hours change;
  // otherwise the start stays empty and the hours stay as they were (never made up).
  const noStart = editing && !log.start_time;
  const timesTouched = noStart && Boolean(opened) && ["date", "start", "end", "hours", "minutes"].some((key) => form[key] !== opened[key]);
  const keepNoStart = noStart && !timesTouched;
  const patch = keepNoStart
    ? { ...entryPatch(form), date: log.date, start_time: log.start_time, end_time: log.end_time, duration_minutes: log.duration_minutes }
    : keepUnchangedTimes(log, entryPatch(form));
  const changes = editing ? entryChanges(log, patch) : [];
  const askReason = editing && needsReason(changes);
  const history = Array.isArray(log?.duration_edits) ? log.duration_edits : [];
  // Staff only see their own tasks; the entry's task stays in the list either way.
  const taskOptions = log?.task_id && !tasks.some((task) => task.id === log.task_id) ? [{ id: log.task_id, title: taskName(log.task_id) }, ...tasks] : tasks;

  const save = async () => {
    if (saving) return;
    const problem = entryProblem(form);
    if (problem) { setError(problem); return; }
    if (editing && !changes.length) { onOpenChange(false); return; }
    if (askReason && !reason.trim()) { setError("Give a short reason: the hours, date, task or staff member changed."); return; }
    const { minutes } = entryTimes(form);
    if (minutes > CONFIRM_ENTRY_MINUTES && !(await confirmAction({
      title: "Is this correct?",
      description: `This entry is ${formatDuration(minutes)}, more than 12 hours.`,
      confirmLabel: "Yes, save it",
      cancelLabel: "Change it",
    }))) return;
    const data = { ...patch, user_id: isAdmin ? patch.user_id : currentUser?.id };
    // No overlapping time for the same person (the database checks again). A save that
    // leaves the person and the times as they were is not checked, as in the database.
    const timesChanged = !editing || log.user_id !== data.user_id || log.start_time !== data.start_time || log.end_time !== data.end_time;
    const clash = timesChanged ? findOverlap(logs, { id: log?.id, ...data }) : null;
    if (clash) {
      setError(overlapMessage(clash, { near: data.start_time, person: userName(data.user_id), you: data.user_id === currentUser?.id, taskTitle: taskName(clash.task_id) }));
      return;
    }
    setSaving(true);
    setError("");
    try {
      if (editing) {
        const entry = historyEntry(log, entryChanges(log, data), { reason, by: currentUser?.full_name || currentUser?.email || currentUser?.id || "" });
        await db.entities.TimeLog.update(log.id, data, {
          base: log,
          // Added to the latest copy, so two edits both stay in the history.
          computed: { duration_edits: (latest) => [...(Array.isArray(latest.duration_edits) ? latest.duration_edits : []), entry] },
        });
      } else {
        // Typed in, not timed: its start may not be exact (shown so in reports).
        await db.entities.TimeLog.create({ ...data, entry_method: "manual" });
      }
      onOpenChange(false);
      onSaved?.();
    } catch (saveError) {
      // The form stays open with what was typed.
      const refused = timerError(saveError);
      setError(refused?.kind === "overlap" || refused?.kind === "running" ? refused.message : actionErrorMessage(editing ? "save the changes" : "save this time entry", saveError));
    } finally {
      setSaving(false);
    }
  };

  const id = (name) => `time-entry-${name}`;
  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit time entry" : "Add time"}</DialogTitle>
          <DialogDescription>{editing ? "Start, end and hours always match." : isAdmin ? "Choose who the time is for." : "This time is added for you."}</DialogDescription>
        </DialogHeader>
        {/* min-w-0: a long task name shortens instead of widening the form on phones. */}
        <div className="grid min-w-0 gap-3 [&>*]:min-w-0">
          <div className="grid gap-1.5">
            <Label htmlFor={id("task")}>Task</Label>
            <Select value={form.task_id} onValueChange={chooseTask}>
              <SelectTrigger id={id("task")} aria-label="Task" className="h-11 min-w-0 md:h-10 [&>span]:truncate"><SelectValue placeholder="Choose a task" /></SelectTrigger>
              <SelectContent>{taskOptions.map((task) => <SelectItem key={task.id} value={task.id}>{taskLabel(task)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {isAdmin && (
            <div className="grid gap-1.5">
              <Label htmlFor={id("user")}>Staff member</Label>
              <Select value={form.user_id} onValueChange={(value) => set({ user_id: value })}>
                <SelectTrigger id={id("user")} aria-label="Staff member" className="h-11 min-w-0 md:h-10 [&>span]:truncate"><SelectValue placeholder="Choose who" /></SelectTrigger>
                <SelectContent>{users.map((person) => <SelectItem key={person.id} value={person.id}>{person.full_name || person.email || "Unnamed"}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={id("date")}>Date</Label>
            <Input id={id("date")} type="date" className="h-11 md:h-10" value={form.date} onChange={(event) => set({ date: event.target.value }, withTimesChanged)} />
          </div>
          {keepNoStart && (
            <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Start time not recorded.</span> The times below are only a suggestion: they are saved only if you change the date, start, end or hours.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor={id("start")}>Start time</Label><Input id={id("start")} type="time" className="h-11 md:h-10" value={form.start} onChange={(event) => set({ start: event.target.value }, endsNextDay(form) ? withHoursChanged : withTimesChanged)} /></div>
            <div className="grid gap-1.5">
              <Label htmlFor={id("end")}>End time{endsNextDay(form) ? " (next day)" : ""}</Label>
              <Input id={id("end")} type="time" className="h-11 md:h-10" value={form.end} onChange={(event) => set({ end: event.target.value }, withTimesChanged)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor={id("hours")}>Hours</Label><Input id={id("hours")} type="number" min="0" max="24" inputMode="numeric" className="h-11 md:h-10" value={form.hours} onChange={(event) => set({ hours: event.target.value }, withHoursChanged)} /></div>
            <div className="grid gap-1.5"><Label htmlFor={id("minutes")}>Minutes</Label><Input id={id("minutes")} type="number" min="0" max="59" inputMode="numeric" className="h-11 md:h-10" value={form.minutes} onChange={(event) => set({ minutes: event.target.value }, withHoursChanged)} /></div>
          </div>
          <div className="flex min-h-11 items-center gap-3">
            <Switch id={id("billable")} checked={form.billable} onCheckedChange={(value) => set({ billable: value })} />
            <Label htmlFor={id("billable")}>Billable</Label>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={id("note")}>Note</Label>
            <Textarea id={id("note")} rows={2} value={form.description} onChange={(event) => set({ description: event.target.value })} />
          </div>
          {askReason && (
            <div className="grid gap-1.5">
              <Label htmlFor={id("reason")}>Reason for the change</Label>
              <Textarea id={id("reason")} rows={2} maxLength={300} placeholder="e.g. Timer left running over lunch" value={reason} onChange={(event) => { setError(""); setReason(event.target.value); }} />
            </div>
          )}
          {history.length > 0 && (
            <section aria-label="Edit history" className="grid gap-1 rounded-md border p-2 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">Edit history</p>
              <ul className="grid gap-1">
                {[...history].reverse().map((item, index) => (
                  <li key={`${item.at}-${index}`} className="break-words">
                    {new Date(item.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{item.by ? `, ${item.by}` : ""}: {describeHistory(item, { taskName, userName })}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="button" className="h-11 md:h-10" onClick={save} disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Add time"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
