import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currencyCode } from "@/lib/format";
import { LEAD_CURRENCIES, SOURCES, STAGES, canSeeValue } from "@/lib/leads";
import { saveLead } from "@/lib/leadActions";

const blank = (userId) => ({
  name: "", company: "", phone: "", whatsapp: "", email: "", service: "", source: "other",
  owner_id: userId, helper_ids: [], next_follow_up: "", notes: "", stage: "new", lost_reason: "",
});

/**
 * Add or edit a lead. Admins choose the owner and who else works on it; staff
 * own the leads they add. The expected value shows only to admins and the owner.
 */
export default function LeadDialog({ open, onOpenChange, lead = null, value = null, isAdmin, userId, users = [], services = [], onSaved }) {
  const [form, setForm] = useState(() => blank(userId));
  const [money, setMoney] = useState({ amount: "", currency: currencyCode() });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setForm(lead ? { ...blank(userId), ...lead, helper_ids: lead.helper_ids || [] } : blank(userId));
    setMoney({ amount: value?.amount ?? "", currency: value?.currency || currencyCode() });
    setError("");
  }, [open, lead?.id]);

  const set = (key, nextValue) => { setError(""); setForm((current) => ({ ...current, [key]: nextValue })); };
  // A new lead is yours; an existing one shows its value to admins and its owner.
  const showValue = lead ? canSeeValue(lead, { isAdmin, userId }) : isAdmin || form.owner_id === userId;
  const staff = users.filter((user) => user.role !== "customer" && (user.status || "active") !== "inactive");

  const submit = async (event) => {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const saved = await saveLead(form, { existing: lead, value: money, canEditValue: showValue && (isAdmin || form.owner_id === userId) });
      onSaved?.(saved);
      onOpenChange(false);
    } catch (saveError) {
      setError(saveError?.message || "The lead could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const field = (id, label, input) => (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {input}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{lead ? "Edit lead" : "New lead"}</DialogTitle>
            <DialogDescription>{isAdmin ? "Everyone on the lead can see and update it. Only the owner and admins see its value." : "You can see and update this lead. Only its owner and admins see its value."}</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {field("lead-name", "Name *", <Input id="lead-name" className="h-11 md:h-10" value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={120} />)}
            {field("lead-company", "Company", <Input id="lead-company" className="h-11 md:h-10" value={form.company} onChange={(event) => set("company", event.target.value)} maxLength={160} />)}
            {field("lead-phone", "Phone", <Input id="lead-phone" type="tel" inputMode="tel" className="h-11 md:h-10" value={form.phone} onChange={(event) => set("phone", event.target.value)} maxLength={30} />)}
            {field("lead-whatsapp", "WhatsApp", <Input id="lead-whatsapp" type="tel" inputMode="tel" className="h-11 md:h-10" value={form.whatsapp} onChange={(event) => set("whatsapp", event.target.value)} maxLength={30} />)}
            {field("lead-email", "Email", <Input id="lead-email" type="email" inputMode="email" className="h-11 md:h-10" value={form.email} onChange={(event) => set("email", event.target.value)} maxLength={200} />)}
            {field("lead-service", "Service needed", <>
              <Input id="lead-service" list="lead-services" className="h-11 md:h-10" value={form.service} onChange={(event) => set("service", event.target.value)} maxLength={120} />
              <datalist id="lead-services">{services.map((service) => <option key={service.id} value={service.name || service.title} />)}</datalist>
            </>)}
            <div className="grid gap-1.5">
              <Label>Source</Label>
              <Select value={form.source || "other"} onValueChange={(next) => set("source", next)}>
                <SelectTrigger aria-label="Source" className="h-11 md:h-10"><SelectValue /></SelectTrigger>
                <SelectContent>{SOURCES.map((source) => <SelectItem key={source.id} value={source.id}>{source.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>Stage</Label>
              <Select value={form.stage || "new"} onValueChange={(next) => set("stage", next)}>
                <SelectTrigger aria-label="Stage" className="h-11 md:h-10"><SelectValue /></SelectTrigger>
                <SelectContent>{STAGES.map((stage) => <SelectItem key={stage.id} value={stage.id}>{stage.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {form.stage === "lost" && (
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="lead-lost-reason">Why was it lost? *</Label>
                <Input id="lead-lost-reason" className="h-11 md:h-10" value={form.lost_reason} onChange={(event) => set("lost_reason", event.target.value)} maxLength={500} />
              </div>
            )}
            {showValue && (
              <div className="grid grid-cols-[1fr_7rem] gap-2 sm:col-span-2">
                {field("lead-value", "Expected value", <Input id="lead-value" type="number" min="0" step="0.01" inputMode="decimal" className="h-11 md:h-10" value={money.amount} onChange={(event) => setMoney((current) => ({ ...current, amount: event.target.value }))} />)}
                <div className="grid gap-1.5">
                  <Label>Currency</Label>
                  <Select value={money.currency} onValueChange={(next) => setMoney((current) => ({ ...current, currency: next }))}>
                    <SelectTrigger aria-label="Currency" className="h-11 md:h-10"><SelectValue /></SelectTrigger>
                    <SelectContent>{[...new Set([currencyCode(), ...LEAD_CURRENCIES])].map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
            )}
            {field("lead-follow-up", "Next follow-up", <Input id="lead-follow-up" type="date" className="h-11 md:h-10" value={form.next_follow_up || ""} onChange={(event) => set("next_follow_up", event.target.value)} />)}
            {isAdmin ? (
              <div className="grid gap-1.5">
                <Label>Owner *</Label>
                <Select value={form.owner_id || ""} onValueChange={(next) => set("owner_id", next)}>
                  <SelectTrigger aria-label="Owner" className="h-11 md:h-10"><SelectValue placeholder="Choose an owner" /></SelectTrigger>
                  <SelectContent>{staff.map((user) => <SelectItem key={user.id} value={user.id}>{user.full_name || user.email}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ) : (
              <div className="grid gap-1.5"><Label>Owner</Label><p className="flex h-10 items-center text-sm">{users.find((user) => user.id === form.owner_id)?.full_name || (form.owner_id === userId ? "You" : "Someone else")}</p></div>
            )}
            {isAdmin && (
              <fieldset className="sm:col-span-2">
                <legend className="mb-1.5 text-sm font-medium">Also working on it</legend>
                <p className="mb-2 text-xs text-muted-foreground">They can see and update the lead, but not its value.</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {staff.filter((user) => user.id !== form.owner_id).map((user) => (
                    <label key={user.id} className="flex min-h-11 items-center gap-2 text-sm md:min-h-8">
                      <input type="checkbox" checked={form.helper_ids.includes(user.id)} onChange={(event) => set("helper_ids", event.target.checked ? [...form.helper_ids, user.id] : form.helper_ids.filter((id) => id !== user.id))} />
                      {user.full_name || user.email}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="lead-notes">Notes</Label>
              <Textarea id="lead-notes" rows={3} maxLength={4000} value={form.notes} onChange={(event) => set("notes", event.target.value)} />
            </div>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save lead"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
