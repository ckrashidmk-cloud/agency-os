import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { db } from "@/lib/dataClient";
import { currencyLabel } from "@/lib/format";
import { readService } from "@/lib/recordFields";
import { saveServiceRate } from "@/lib/serviceRates";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const CATEGORIES = ["design", "development", "marketing", "social_media", "consulting", "other"];
const EMPTY = { name: "", category: "other", pricing_type: "fixed", default_amount: "", default_unit: "", description: "", is_active: true };
const label = (value) => value.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase());

/**
 * `ratesReady`: the ServiceRate records exist (migration 20270109 has run). Then the
 * amount is saved there, where only admins can read it, and `rate` is its current
 * value. Before that, the amount is kept on the service as before.
 */
export default function ServiceDialog({ open, onOpenChange, service, onSaved, ratesReady = false, rate = null }) {
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // Filled when it opens, another service is chosen or its rate first arrives;
  // never while typing.
  useFillOnOpen(open, [service?.id || "", Boolean(ratesReady && rate != null)], () => {
    setError("");
    if (service) {
      const s = readService(service);
      setForm({
        name: s.name || "",
        category: s.category || "other",
        pricing_type: s.pricing_type,
        default_amount: (ratesReady && rate !== null && rate !== undefined ? rate : s.default_amount) ?? "",
        default_unit: s.default_unit || "",
        description: s.description || "",
        is_active: s.is_active !== false,
      });
    } else {
      setForm(EMPTY);
    }
  });

  const categories = form.category && !CATEGORIES.includes(form.category) ? [...CATEGORIES, form.category] : CATEGORIES;
  const canSave = form.name.trim() && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    const amount = form.default_amount === "" ? null : Number(form.default_amount);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      setError("Enter an amount of 0 or more.");
      return;
    }
    const data = {
      name: form.name.trim(),
      category: form.category,
      pricing_type: form.pricing_type,
      // With rates ready, the amount moves to the admin-only ServiceRate record.
      default_amount: ratesReady ? null : amount,
      default_unit: form.default_unit.trim(),
      description: form.description,
      is_active: form.is_active,
    };
    setSaving(true);
    setError("");
    try {
      let saved;
      if (ratesReady && service?.id) {
        // The rate first, so a failure never loses the amount.
        await saveServiceRate(service.id, amount);
        saved = await db.entities.Service.update(service.id, data, { base: service });
      } else if (ratesReady) {
        saved = await db.entities.Service.create(data);
        try {
          await saveServiceRate(saved.id, amount);
        } catch (rateError) {
          await onSaved?.(saved);
          throw new Error(`The service was saved, but its rate was not: ${rateError?.message || "please try again"}. Edit it to add the rate.`);
        }
      } else {
        saved = service?.id ? await db.entities.Service.update(service.id, data, { base: service }) : await db.entities.Service.create(data);
      }
      onOpenChange(false);
      await onSaved?.(saved);
    } catch (err) {
      console.error("Service save failed:", err);
      setError(err?.message || "The service could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{service ? "Edit Service" : "New Service"}</DialogTitle></DialogHeader>
        <form id="service-form" className="grid gap-4 py-2" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
          <div className="grid gap-1.5">
            <Label htmlFor="service-name">Name *</Label>
            <Input id="service-name" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Brand Strategy" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="service-category">Category</Label>
              <Select value={form.category} onValueChange={(v) => set("category", v)}>
                <SelectTrigger id="service-category" aria-label="Category"><SelectValue /></SelectTrigger>
                <SelectContent>{categories.map((c) => <SelectItem key={c} value={c}>{label(c)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="service-pricing">Pricing Type</Label>
              <Select value={form.pricing_type} onValueChange={(v) => set("pricing_type", v)}>
                <SelectTrigger id="service-pricing" aria-label="Pricing Type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="fixed">Fixed price</SelectItem>
                  <SelectItem value="hourly">Hourly rate</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="service-amount">
                {form.pricing_type === "hourly" ? "Hourly Rate" : "Default Amount"} ({currencyLabel()})
              </Label>
              <Input id="service-amount" type="number" min="0" step="any" value={form.default_amount} onChange={(e) => set("default_amount", e.target.value)} placeholder={form.pricing_type === "hourly" ? "1500" : "25000"} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="service-unit">Default unit</Label>
              <Input id="service-unit" value={form.default_unit} maxLength={20} onChange={(e) => set("default_unit", e.target.value)} placeholder={form.pricing_type === "hourly" ? "hour" : "month, post, page"} />
            </div>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">
            {ratesReady ? "Only admins can see the amount." : "Until the database update runs, the amount is kept on the service, as before."}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="service-description">Description</Label>
            <Textarea id="service-description" value={form.description} onChange={(e) => set("description", e.target.value)} rows={3} />
          </div>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-emerald-600" checked={form.is_active} onChange={(e) => set("is_active", e.target.checked)} />
            Active (offered on invoices and proposals)
          </label>
          {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="submit" form="service-form" disabled={!canSave}>
            {saving ? "Saving…" : service ? "Save Changes" : "Create Service"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
