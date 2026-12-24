import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Mail, MessageCircle, Phone } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { db } from "@/lib/dataClient";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { ACTIVITY_TYPES, activityLabel, canSeeValue, duplicateClients, leadName, leadStage, sourceLabel, stageLabel } from "@/lib/leads";
import { createClientFromLead, logLeadActivity } from "@/lib/leadActions";
import { confirmAction } from "@/components/ConfirmDialog";
import { useToast } from "@/components/ui/use-toast";

const tel = (value) => String(value || "").replace(/[^\d+]/g, "");
const wa = (value) => String(value || "").replace(/\D/g, "");

/** One lead: details, value (when allowed), its history, and logging a call, meeting or note. */
export default function LeadPanel({ lead, value, open, onOpenChange, isAdmin, userId, users = [], clients = [], onEdit, onChanged }) {
  const { toast } = useToast();
  const [activity, setActivity] = useState(null);
  const [form, setForm] = useState({ type: "call", note: "", date: todayISO(), next: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const nameOf = (id) => users.find((user) => user.id === id)?.full_name || (id === userId ? "You" : "Team member");

  const loadActivity = async () => {
    if (!lead) return;
    try {
      const rows = await db.entities.LeadActivity.filter({ lead_id: lead.id });
      setActivity([...rows].sort((a, b) => String(b.at || b.created_date).localeCompare(String(a.at || a.created_date))));
    } catch {
      setActivity(undefined);
    }
  };
  useEffect(() => {
    if (open && lead) { setActivity(null); setForm({ type: "call", note: "", date: todayISO(), next: lead.next_follow_up || "" }); setError(""); loadActivity(); }
  }, [open, lead?.id]);

  if (!lead) return null;
  const stage = leadStage(lead);
  const seeValue = canSeeValue(lead, { isAdmin, userId });

  const log = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await logLeadActivity(lead, { type: form.type, note: form.note, date: form.date, nextFollowUp: form.next }, { userId });
      setForm((current) => ({ ...current, note: "" }));
      await loadActivity();
      onChanged?.();
    } catch (saveError) {
      setError(saveError?.message || "It could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const makeClient = async () => {
    const duplicates = duplicateClients(lead, clients);
    let linkClientId = "";
    if (duplicates.length) {
      const first = duplicates[0];
      const link = await confirmAction({
        title: `${first.client.company_name || "A client"} already has this ${first.matches.join(" and ")}`,
        description: `Link ${leadName(lead)} to ${first.client.company_name || "that client"} instead of adding a new client?${duplicates.length > 1 ? ` ${duplicates.length - 1} other client${duplicates.length > 2 ? "s match" : " matches"} too.` : ""}`,
        confirmLabel: "Link to that client",
        cancelLabel: "Choose again",
      });
      if (link) linkClientId = first.client.id;
      else if (!(await confirmAction({ title: "Add a new client anyway?", description: "There will be two clients with the same contact details.", confirmLabel: "Add new client" }))) return;
    } else if (!(await confirmAction({ title: `Add ${lead.company || lead.name} as a client?`, description: "Name, company, phone, WhatsApp, email and currency are copied from the lead.", confirmLabel: "Add client" }))) {
      return;
    }
    try {
      const { client, created } = await createClientFromLead(lead, { value, linkClientId });
      toast({ title: created ? "Client added" : "Lead linked to the client", description: client.company_name });
      onChanged?.();
    } catch (saveError) {
      toast({ title: "The client could not be added", description: saveError?.message, variant: "destructive" });
    }
  };

  const detail = (label, content) => content ? <div><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm">{content}</dd></div> : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{leadName(lead)}</SheetTitle>
          <SheetDescription>{[lead.company && lead.name ? lead.company : "", stageLabel(stage), sourceLabel(lead.source)].filter(Boolean).join(" · ")}</SheetDescription>
        </SheetHeader>

        <div className="mt-3 flex flex-wrap gap-2">
          {lead.phone && <Button asChild variant="outline" className="h-11 md:h-9"><a href={`tel:${tel(lead.phone)}`}><Phone className="mr-1 h-4 w-4" aria-hidden="true" />Call</a></Button>}
          {(lead.whatsapp || lead.phone) && <Button asChild variant="outline" className="h-11 md:h-9"><a href={`https://wa.me/${wa(lead.whatsapp || lead.phone)}`} target="_blank" rel="noreferrer"><MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />WhatsApp</a></Button>}
          {lead.email && <Button asChild variant="outline" className="h-11 md:h-9"><a href={`mailto:${lead.email}`}><Mail className="mr-1 h-4 w-4" aria-hidden="true" />Email</a></Button>}
          <Button variant="outline" className="h-11 md:h-9" onClick={onEdit}>Edit</Button>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3">
          {detail("Phone", lead.phone)}
          {detail("WhatsApp", lead.whatsapp)}
          {detail("Email", lead.email)}
          {detail("Service needed", lead.service)}
          {detail("Owner", nameOf(lead.owner_id))}
          {detail("Also working on it", (lead.helper_ids || []).map(nameOf).join(", "))}
          {detail("Next follow-up", lead.next_follow_up ? formatDate(lead.next_follow_up) : "")}
          {seeValue && detail("Expected value", value?.amount != null && value?.amount !== "" ? formatCurrency(value.amount, value.currency) : "Not set")}
          {stage === "lost" && detail("Lost because", lead.lost_reason)}
        </dl>
        {lead.notes && <p className="mt-3 whitespace-pre-wrap rounded-lg bg-muted/40 p-3 text-sm">{lead.notes}</p>}

        {isAdmin && (
          <div className="mt-4 flex flex-wrap gap-2">
            {!lead.client_id && stage !== "lost" && stage !== "won" && <Button asChild variant="outline" className="h-11 md:h-9"><Link to={`/proposals/new?lead=${lead.id}`}>Create proposal</Link></Button>}
            {stage === "won" && !lead.client_id && <Button className="h-11 md:h-9" onClick={makeClient}>Create client</Button>}
          </div>
        )}
        {lead.client_id && <p className="mt-3 text-sm">Became a client: <Link className="font-medium text-primary hover:underline" to="/clients">{clients.find((client) => client.id === lead.client_id)?.company_name || "Open clients"}</Link></p>}
        {!isAdmin && stage === "won" && !lead.client_id && <p className="mt-3 text-sm text-muted-foreground">An admin adds the client.</p>}

        <form onSubmit={log} className="mt-5 rounded-xl border p-3" noValidate>
          <h3 className="text-sm font-semibold">Log activity</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Type</Label>
              <Select value={form.type} onValueChange={(next) => setForm((current) => ({ ...current, type: next }))}>
                <SelectTrigger aria-label="Activity type" className="h-11 md:h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{ACTIVITY_TYPES.map((type) => <SelectItem key={type.id} value={type.id}>{type.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="activity-date">Date</Label>
              <Input id="activity-date" type="date" className="h-11 md:h-9" value={form.date} onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))} />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="activity-note">What happened</Label>
              <Textarea id="activity-note" rows={2} maxLength={2000} value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="activity-next">Next follow-up</Label>
              <Input id="activity-next" type="date" className="h-11 md:h-9" value={form.next} onChange={(event) => setForm((current) => ({ ...current, next: event.target.value }))} />
            </div>
          </div>
          {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
          <Button type="submit" className="mt-3 h-11 md:h-9" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
        </form>

        <h3 className="mt-5 text-sm font-semibold">History</h3>
        {activity === null && <p className="mt-2 text-sm text-muted-foreground" role="status">Loading…</p>}
        {activity === undefined && <p className="mt-2 text-sm text-destructive" role="alert">The history could not be loaded. <Button variant="link" className="h-auto p-0" onClick={loadActivity}>Try again</Button></p>}
        {Array.isArray(activity) && (
          <ol className="mt-2 space-y-2" aria-label="Lead history">
            {activity.length === 0 && <li className="text-sm text-muted-foreground">Nothing yet.</li>}
            {activity.map((item) => (
              <li key={item.id} className="rounded-lg border p-2.5 text-sm">
                <p className="font-medium">{activityLabel(item)}</p>
                {item.note && <p className="whitespace-pre-wrap">{item.note}</p>}
                <p className="text-xs text-muted-foreground">{formatDate(String(item.at || item.created_date).slice(0, 10))} · {nameOf(item.by)}</p>
              </li>
            ))}
          </ol>
        )}
      </SheetContent>
    </Sheet>
  );
}
