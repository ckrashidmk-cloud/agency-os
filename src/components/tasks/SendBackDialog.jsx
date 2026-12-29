import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { STAGE_LABELS } from "@/lib/taskApproval";

/** Asks why a task is sent back from Review. The assignee sees the reason on the task. */
export default function SendBackDialog({ task, to, onCancel, onConfirm }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setReason(""); setSaving(false); }, [task?.id, to]);
  const trimmed = reason.trim();

  const submit = async (event) => {
    event.preventDefault();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onConfirm(trimmed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={Boolean(task)} onOpenChange={(open) => { if (!open && !saving) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Send back to {STAGE_LABELS[to] || "In Progress"}</DialogTitle>
            <DialogDescription>
              Say what needs changing in “{task?.title}”. The assignee sees this on the task.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="send-back-reason">Reason (required)</Label>
            <Textarea id="send-back-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={4} maxLength={2000} autoFocus placeholder="For example: the logo is too small on the poster." />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={!trimmed || saving}>{saving ? "Sending back…" : "Send back"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
