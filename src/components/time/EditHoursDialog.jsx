import React, { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { db } from "@/lib/dataClient";
import { formatDuration } from "@/lib/format";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { durationEdit } from "@/lib/forgottenTimer";

/** Admins change the hours of a finished, not invoiced entry, with a reason. The old value is kept. */
export default function EditHoursDialog({ log, open, onOpenChange, onSaved, by, taskTitle = "" }) {
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useFillOnOpen(open, log?.id || "", () => {
    const total = Number(log?.duration_minutes) || 0;
    setHours(String(Math.floor(total / 60)));
    setMinutes(String(total % 60));
    setReason("");
    setError("");
  });
  if (!log) return null;

  const save = async () => {
    if (saving) return;
    const result = durationEdit(log, { minutes: (Number(hours) || 0) * 60 + (Number(minutes) || 0), reason, by });
    if (result.error) { setError(result.error); return; }
    setSaving(true);
    setError("");
    try {
      await db.entities.TimeLog.update(log.id, result.patch, {
        base: log,
        // The history is added to the latest copy, so two edits both stay.
        computed: { duration_edits: (latest) => [...(Array.isArray(latest.duration_edits) ? latest.duration_edits : []), result.entry] },
      });
      onOpenChange(false);
      onSaved?.();
    } catch (saveError) {
      setError(saveError?.message || "The hours could not be changed. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change hours</DialogTitle>
          <DialogDescription>{taskTitle ? `${taskTitle}. ` : ""}Now {formatDuration(log.duration_minutes)}. The old value and your reason are kept on the entry.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1.5"><Label htmlFor="edit-hours">Hours</Label><Input id="edit-hours" type="number" min="0" inputMode="numeric" className="h-11" value={hours} onChange={(event) => setHours(event.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="edit-minutes">Minutes</Label><Input id="edit-minutes" type="number" min="0" max="59" inputMode="numeric" className="h-11" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="edit-hours-reason">Reason</Label>
          <Textarea id="edit-hours-reason" rows={2} maxLength={300} placeholder="e.g. Timer left running over lunch" value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="button" className="h-11 md:h-10" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save hours"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
