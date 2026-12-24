import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addDaysISO, todayISO } from "@/lib/format";
import { quickLead } from "@/lib/leads";
import { saveLead } from "@/lib/leadActions";

/**
 * Quick add, for a phone: name, phone, service and follow-up date (tomorrow by
 * default), one Save. You are the owner. Everything else can be added later.
 */
export default function QuickAddLead({ open, onOpenChange, userId, services = [], onSaved }) {
  const blank = () => ({ name: "", phone: "", service: "", next_follow_up: addDaysISO(todayISO(), 1) });
  const [form, setForm] = useState(blank);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  useEffect(() => { if (open) { setForm(blank()); setError(""); } }, [open]);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    if (savingRef.current) return;
    if (!form.name.trim()) { setError("Enter a name."); return; }
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const lead = await saveLead(quickLead(form, { userId }));
      onSaved?.(lead);
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The lead could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Quick add lead</DialogTitle>
            <DialogDescription>Just the essentials. Add the rest later.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="quick-lead-name">Name *</Label>
              <Input id="quick-lead-name" autoFocus autoComplete="off" className="h-12 text-base" value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={120} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="quick-lead-phone">Phone</Label>
              <Input id="quick-lead-phone" type="tel" inputMode="tel" autoComplete="off" className="h-12 text-base" value={form.phone} onChange={(event) => set("phone", event.target.value)} maxLength={30} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="quick-lead-service">Service needed</Label>
              <Input id="quick-lead-service" list="quick-lead-services" className="h-12 text-base" value={form.service} onChange={(event) => set("service", event.target.value)} maxLength={120} />
              <datalist id="quick-lead-services">{services.map((service) => <option key={service.id} value={service.name || service.title} />)}</datalist>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="quick-lead-follow-up">Follow up on</Label>
              <Input id="quick-lead-follow-up" type="date" className="h-12 text-base" value={form.next_follow_up} onChange={(event) => set("next_follow_up", event.target.value)} />
            </div>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="submit" className="h-12 w-full text-base sm:w-auto" disabled={saving}>{saving ? "Saving…" : "Save lead"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
