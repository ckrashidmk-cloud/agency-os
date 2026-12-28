import React, { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { stopTimer } from "@/lib/timerService";
import { formatDuration } from "@/lib/format";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { announceTimerStopped, runningMinutes, stopWithRealTime, toLocalInput } from "@/lib/forgottenTimer";

/**
 * Stops a timer that ran a long time. Nothing is saved until the person enters
 * the real end time, or the hours they really worked. With onRealTime, the real time
 * is handed back instead of saved (a Switch uses it, in one step with the next start).
 * onStopped(result) gets { stopped, overlaps }.
 */
export default function StopTimerDialog({ log, open, onOpenChange, onStopped, onRealTime, taskTitle = "" }) {
  const [how, setHow] = useState("end");
  const [end, setEnd] = useState("");
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useFillOnOpen(open, log?.id || "", () => { setHow("end"); setEnd(""); setHours(""); setMinutes(""); setError(""); });
  if (!log) return null;
  const ran = runningMinutes(log);
  const started = new Date(log.start_time);

  const save = async () => {
    if (saving) return;
    const entered = how === "end"
      ? { end: end ? new Date(end) : new Date(NaN) }
      : { minutes: (Number(hours) || 0) * 60 + (Number(minutes) || 0) };
    const result = stopWithRealTime(log, entered);
    if (result.error) { setError(result.error); return; }
    if (onRealTime) { onRealTime(result.patch); return; }
    setSaving(true);
    setError("");
    try {
      const stopped = await stopTimer(log, { realEnd: result.patch.end_time, note: result.patch.timer_note || "" });
      announceTimerStopped(log.id);
      onOpenChange(false);
      onStopped?.(stopped);
    } catch (saveError) {
      setError(`${saveError?.message || "The timer could not be stopped."} It is still running; try again.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Enter the real time</DialogTitle>
          <DialogDescription>
            {taskTitle ? `${taskTitle}: t` : "T"}his timer has run for {formatDuration(ran)}, since {started.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. Enter when you really stopped, or how long you worked. Nothing is saved until you do.
          </DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label="Enter the real time as" className="grid grid-cols-2 gap-2">
          {[["end", "End time"], ["hours", "Hours worked"]].map(([value, label]) => (
            <Button key={value} type="button" role="radio" aria-checked={how === value} variant={how === value ? "default" : "outline"} className="h-11" onClick={() => { setHow(value); setError(""); }}>{label}</Button>
          ))}
        </div>
        {how === "end" ? (
          <div className="grid gap-1.5">
            <Label htmlFor="stop-real-end">When did you stop?</Label>
            <Input id="stop-real-end" type="datetime-local" className="h-11" min={toLocalInput(started)} max={toLocalInput(new Date())} value={end} onChange={(event) => setEnd(event.target.value)} />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="stop-real-hours">Hours</Label><Input id="stop-real-hours" type="number" min="0" inputMode="numeric" className="h-11" value={hours} onChange={(event) => setHours(event.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="stop-real-minutes">Minutes</Label><Input id="stop-real-minutes" type="number" min="0" max="59" inputMode="numeric" className="h-11" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></div>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => onOpenChange(false)} disabled={saving}>Cancel, keep it running</Button>
          <Button type="button" className="h-11 md:h-10" onClick={save} disabled={saving}>{saving ? "Stopping…" : onRealTime ? "Stop and switch" : "Stop timer"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
