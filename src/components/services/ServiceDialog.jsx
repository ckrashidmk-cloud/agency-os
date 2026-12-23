import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { db } from "@/lib/dataClient";
import { currencyLabel } from "@/lib/format";
import { readService } from "@/lib/recordFields";

const CATEGORIES = ["design", "development", "marketing", "social_media", "consulting", "other"];
const EMPTY = { name: "", category: "other", pricing_type: "fixed", default_amount: "", description: "", is_active: true };
const label = (value) => value.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase());

export default function ServiceDialog({ open, onOpenChange, service, onSaved }) {
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setError("");
    if (service) {
      const s = readService(service);
      setForm({
        name: s.name || "",
        category: s.category || "other",
        pricing_type: s.pricing_type,
        default_amount: s.default_amount ?? "",
        description: s.description || "",
        is_active: s.is_active !== false,
      });
    } else {
      setForm(EMPTY);
    }
  }, [service, open]);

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
      default_amount: amount,
      description: form.description,
      is_active: form.is_active,
    };
    setSaving(true);
    setError("");
    try {
      const saved = service?.id
        ? await db.entities.Service.update(service.id, data)
        : await db.entities.Service.create(data);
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
          <div className="grid gap-1.5">
            <Label htmlFor="service-amount">
              {form.pricing_type === "hourly" ? "Hourly Rate" : "Default Amount"} ({currencyLabel()})
            </Label>
            <Input id="service-amount" type="number" min="0" step="any" value={form.default_amount} onChange={(e) => set("default_amount", e.target.value)} placeholder={form.pricing_type === "hourly" ? "1500" : "25000"} />
          </div>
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
