import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { db } from "@/lib/dataClient";
import { currencyLabel } from "@/lib/format";
import { currencyForClient, recordCurrency } from "@/lib/money";
import { readProposal } from "@/lib/recordFields";

const STATUSES = ["draft", "sent", "approved", "rejected"];
const EMPTY = { title: "", client_id: "", status: "draft", value: "", valid_until: "", scope: "" };
const label = (status) => status.charAt(0).toUpperCase() + status.slice(1);

export default function ProposalDialog({ open, onOpenChange, proposal, lookups, clients, onSaved }) {
  const clientList = clients || lookups?.clients || [];
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setError("");
    if (proposal) {
      const p = readProposal(proposal);
      setForm({
        title: p.title || "",
        client_id: p.client_id || "",
        status: p.status || "draft",
        value: p.value ?? "",
        valid_until: p.valid_until || "",
        scope: p.scope || "",
      });
    } else {
      setForm(EMPTY);
    }
  }, [proposal, open]);

  // Keep a saved status (e.g. "converted") selectable even though it is not offered for new proposals.
  const statuses = form.status && !STATUSES.includes(form.status) ? [...STATUSES, form.status] : STATUSES;
  const canSave = form.title.trim() && form.client_id && !saving;
  // A saved proposal keeps its currency (older ones without one use the workspace's);
  // a new one takes the chosen client's.
  const currency = proposal?.id ? recordCurrency(proposal) : currencyForClient(clientList.find((c) => c.id === form.client_id));

  const handleSave = async () => {
    if (!canSave) return;
    const value = form.value === "" ? null : Number(form.value);
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      setError("Enter a value of 0 or more.");
      return;
    }
    const data = {
      title: form.title.trim(),
      client_id: form.client_id,
      status: form.status,
      value,
      valid_until: form.valid_until || null,
      scope: form.scope,
      ...(proposal?.id ? {} : { currency }),
    };
    setSaving(true);
    setError("");
    try {
      const saved = proposal?.id
        ? await db.entities.Proposal.update(proposal.id, data)
        : await db.entities.Proposal.create(data);
      onOpenChange(false);
      await onSaved?.(saved);
    } catch (err) {
      console.error("Proposal save failed:", err);
      setError(err?.message || "The proposal could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{proposal ? "Edit Proposal" : "New Proposal"}</DialogTitle></DialogHeader>
        <form id="proposal-form" className="grid gap-4 py-2" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
          <div className="grid gap-1.5">
            <Label htmlFor="proposal-title">Title *</Label>
            <Input id="proposal-title" value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Q4 Marketing Proposal" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-client">Client *</Label>
              <Select value={form.client_id} onValueChange={(v) => set("client_id", v)}>
                <SelectTrigger id="proposal-client" aria-label="Client"><SelectValue placeholder="Select client…" /></SelectTrigger>
                <SelectContent>
                  {clientList.map((c) => <SelectItem key={c.id} value={c.id}>{c.company_name || c.name || "Unnamed client"}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-status">Status</Label>
              <Select value={form.status} onValueChange={(v) => set("status", v)}>
                <SelectTrigger id="proposal-status" aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent>{statuses.map((s) => <SelectItem key={s} value={s}>{label(s)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-value">Value ({currencyLabel(currency)})</Label>
              <Input id="proposal-value" type="number" min="0" step="any" value={form.value} onChange={(e) => set("value", e.target.value)} placeholder="5000" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-valid-until">Valid Until</Label>
              <Input id="proposal-valid-until" type="date" value={form.valid_until} onChange={(e) => set("valid_until", e.target.value)} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="proposal-scope">Scope</Label>
            <Textarea id="proposal-scope" value={form.scope} onChange={(e) => set("scope", e.target.value)} rows={3} placeholder="What's included…" />
          </div>
          {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="submit" form="proposal-form" disabled={!canSave}>
            {saving ? "Saving…" : proposal ? "Save Changes" : "Create Proposal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
