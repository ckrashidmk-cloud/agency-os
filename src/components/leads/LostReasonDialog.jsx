import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** Moving a lead to Lost asks why. */
export default function LostReasonDialog({ lead, open, onOpenChange, onConfirm }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setReason(""); setError(""); } }, [open]);
  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    if (!reason.trim()) { setError("Give a reason."); return; }
    setSaving(true);
    try {
      await onConfirm(reason.trim());
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The lead could not be updated.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Why was {lead?.company || lead?.name || "this lead"} lost?</DialogTitle>
            <DialogDescription>The reason is kept in the lead's history.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-1.5">
            <Label htmlFor="lost-reason">Reason *</Label>
            <Textarea id="lost-reason" autoFocus rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: went with another agency, budget too low" />
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={saving}>{saving ? "Saving…" : "Mark as lost"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
