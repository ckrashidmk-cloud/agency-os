import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import ServicePicker, { addOrFill } from "@/components/services/ServicePicker";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import { AlertTriangle, ArrowLeft, Plus, Trash2 } from "lucide-react";
import { currencyLabel, formatCurrency, formatDate, todayISO } from "@/lib/format";
import { currencyForClient } from "@/lib/money";
import { DEFAULT_DUE_DAYS, STARTER_TEMPLATES, TAX_TYPES, invoiceTotals, isRealInvoice } from "@/lib/invoices";
import { REPEATS, RECURRING_MIGRATION, duePeriods, nextPeriod, scheduleFieldsFrom } from "@/lib/recurring";

const NONE = "__none__";
const blankItem = () => ({ description: "", unit: "", hsn_sac: "", quantity: "1", rate: "" });
const text = (value) => (value === null || value === undefined ? "" : String(value));

function blankForm() {
  const today = todayISO();
  return {
    name: "", client_id: "", currency: "", purpose: "",
    items: [blankItem()], discount_percent: "", tax_enabled: false, tax_type: "", tax_rate: "", place_of_supply: "", client_tax_id: "",
    notes: "", terms: "", due_days: String(DEFAULT_DUE_DAYS),
    start_date: today, repeat: "monthly", day_of_month: String(Number(today.slice(8, 10))), until_stopped: true, end_date: "",
  };
}

const formFrom = (record) => ({
  ...blankForm(),
  ...Object.fromEntries(Object.entries(record).filter(([key]) => key in blankForm())),
  items: (record.items?.length ? record.items : [blankItem()]).map((item) => ({ ...blankItem(), ...item, quantity: text(item.quantity), rate: text(item.rate) })),
  discount_percent: text(record.discount_percent),
  tax_rate: text(record.tax_rate),
  due_days: text(record.due_days),
  day_of_month: text(record.day_of_month),
  until_stopped: !record.end_date,
  end_date: record.end_date || "",
});

export default function RecurringInvoiceEditor() {
  const { id } = useParams();
  const isNew = id === "new";
  const navigate = useNavigate();
  const { user } = useAuth();
  const lookups = useLookups();
  const { toast } = useToast();
  const { state, recheck } = useMigrationReady(user?.id, RECURRING_MIGRATION);
  const [record, setRecord] = useState(null);
  const [form, setForm] = useState(blankForm);
  const [sources, setSources] = useState({ templates: [], invoices: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const clients = lookups.clients || [];
  const client = clients.find((item) => item.id === form.client_id) || null;
  const currency = form.currency || currencyForClient(client);
  const money = (value) => formatCurrency(value, currency);
  const set = (key, value) => { setError(""); setForm((current) => ({ ...current, [key]: value })); };
  const setItem = (index, key, value) => set("items", form.items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const invoices = await db.entities.Invoice.list("-created_date", 300).catch(() => []);
      setSources({
        templates: (invoices || []).filter((item) => item.is_template),
        invoices: (invoices || []).filter((item) => isRealInvoice(item) && item.status !== "draft").slice(0, 50),
      });
      if (!isNew) {
        const found = await db.entities.RecurringInvoice.get(id);
        if (!found) throw new Error("This recurring invoice was not found. It may have been deleted.");
        setRecord(found);
        setForm(formFrom(found));
      }
    } catch (failure) {
      setLoadError(failure.message || "The recurring invoice could not be loaded.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { if (state === "ready") load(); }, [state, id]);

  const startFrom = async (value) => {
    if (value === NONE) return;
    const [kind, sourceId] = value.split(":");
    const source = kind === "starter" ? STARTER_TEMPLATES.find((item) => item.id === sourceId)
      : [...sources.templates, ...sources.invoices].find((item) => item.id === sourceId);
    if (!source) return;
    const typed = form.items.some((item) => String(item.description).trim() || Number(item.rate) > 0);
    if (typed && !(await confirmAction({
      title: "Replace the items you typed?",
      description: "The items, tax, notes and terms are replaced with the chosen one's.",
      confirmLabel: "Replace items",
    }))) return;
    const fields = scheduleFieldsFrom(source);
    setForm((current) => ({
      ...current,
      ...Object.fromEntries(Object.entries(fields).filter(([key]) => key !== "items")),
      items: fields.items.length ? fields.items.map((item) => ({ ...blankItem(), ...item, quantity: text(item.quantity), rate: text(item.rate) })) : current.items,
      discount_percent: text(fields.discount_percent),
      tax_rate: text(fields.tax_rate),
      due_days: text(fields.due_days ?? current.due_days),
      name: current.name || source.template_name || source.name || source.purpose || "",
      client_id: fields.client_id || current.client_id,
      currency: fields.client_id ? fields.currency : current.currency,
    }));
  };

  const totals = useMemo(() => invoiceTotals({ items: form.items, discount_percent: form.discount_percent, tax_enabled: form.tax_enabled, tax_type: form.tax_type, tax_rate: form.tax_rate }), [form]);

  const problem = () => {
    if (!form.name.trim()) return "Give it a name, for example “Monthly social media”.";
    if (!form.client_id) return "Choose the client.";
    if (!form.items.length || form.items.some((item) => !String(item.description).trim())) return "Give every item a description.";
    if (form.items.some((item) => Number(item.quantity) < 0 || Number(item.rate) < 0)) return "Quantities and rates cannot be negative.";
    if (!(totals.total > 0)) return "The total must be more than 0. Enter your rates.";
    if (form.tax_enabled && !form.tax_type) return "Choose the tax type, or turn tax off.";
    if (form.tax_enabled && !(Number(form.tax_rate) > 0)) return "Enter the tax rate. It is never filled in for you.";
    if (!form.start_date) return "Enter the start date.";
    const day = Number(form.day_of_month);
    if (!Number.isInteger(day) || day < 1 || day > 31) return "The day of the month must be from 1 to 31.";
    if (!form.until_stopped && (!form.end_date || form.end_date < form.start_date)) return "Enter an end date after the start date, or choose “Until stopped”.";
    if (form.due_days !== "" && !(Number(form.due_days) >= 0)) return "Due days cannot be negative.";
    return "";
  };

  const save = async () => {
    if (savingRef.current) return;
    const issue = problem();
    if (issue) { setError(issue); return; }
    const data = {
      name: form.name.trim(),
      client_id: form.client_id,
      currency,
      purpose: form.purpose || form.name.trim(),
      items: totals.lines.map(({ description, unit, hsn_sac, quantity, rate }) => ({ description: description.trim(), unit: unit || "", hsn_sac: hsn_sac || "", quantity: Number(quantity) || 0, rate: Number(rate) || 0 })),
      discount_percent: form.discount_percent === "" ? null : Number(form.discount_percent),
      tax_enabled: form.tax_enabled,
      tax_type: form.tax_enabled ? form.tax_type : "",
      tax_rate: form.tax_enabled ? Number(form.tax_rate) : null,
      place_of_supply: form.tax_enabled ? form.place_of_supply.trim() : "",
      client_tax_id: String(form.client_tax_id || client?.tax_id || "").replace(/\s+/g, "").toUpperCase(),
      notes: form.notes,
      terms: form.terms,
      due_days: form.due_days === "" ? DEFAULT_DUE_DAYS : Number(form.due_days),
      start_date: form.start_date,
      repeat: form.repeat,
      day_of_month: Number(form.day_of_month),
      end_date: form.until_stopped ? "" : form.end_date,
      ...(record ? {} : { status: "active", last_period: "" }),
    };
    const preview = { ...record, ...data };
    const due = duePeriods(preview);
    if (due.length > 1 || (!record && due.length === 1)) {
      // Past periods are listed on the Recurring invoices page, never made all at once.
      if (!(await confirmAction({
        title: `${due.length} period${due.length === 1 ? " is" : "s are"} already due`,
        description: `${due.map(formatDate).join(", ")}. After saving, they are listed for you to choose which to make as drafts.`,
        confirmLabel: "Save",
      }))) return;
      data.needs_review = true;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = record ? await db.entities.RecurringInvoice.update(record.id, data, { base: record }) : await db.entities.RecurringInvoice.create(data);
      toast({ title: "Recurring invoice saved", description: record ? "Changes apply to drafts made from now on." : nextPeriod(saved) ? `First draft: ${formatDate(nextPeriod(saved))}` : undefined });
      navigate("/recurring-invoices");
    } catch (saveError) {
      console.error("Recurring invoice save failed:", saveError);
      setError(saveError?.message || "It could not be saved. Please try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const header = (
    <>
      <Link to="/recurring-invoices" className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> Recurring invoices</Link>
      <PageHeader title={isNew ? "New recurring invoice" : record?.name || "Recurring invoice"} description="Each period makes a draft invoice. You check it and send it yourself." />
    </>
  );
  if (state !== "ready") return <div>{header}<NotReadyPanel state={state} onRecheck={recheck} /></div>;
  if (loading) return <div>{header}<ListSkeleton rows={5} label="Loading" /></div>;
  if (loadError) return <div>{header}<LoadErrorPanel what="the recurring invoice" onRetry={load} /></div>;

  return (
    <div className="pb-24">
      {header}
      {record && <p className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">Changes apply only to drafts made from now on. Drafts already made keep their items and prices.</p>}
      {error && <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{error}</p>}
      <div className="max-w-3xl space-y-4">
        <section className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2" aria-label="Recurring invoice">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="rec-start-from">Start from</Label>
            <Select value={NONE} onValueChange={startFrom}>
              <SelectTrigger id="rec-start-from" aria-label="Start from"><SelectValue placeholder="An invoice template or an existing invoice" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>An invoice template or an existing invoice</SelectItem>
                {STARTER_TEMPLATES.map((item) => <SelectItem key={item.id} value={`starter:${item.id}`}>Template: {item.name}</SelectItem>)}
                {sources.templates.map((item) => <SelectItem key={item.id} value={`template:${item.id}`}>Template: {item.template_name || "Untitled"}</SelectItem>)}
                {sources.invoices.map((item) => <SelectItem key={item.id} value={`invoice:${item.id}`}>Invoice {item.invoice_number || "Draft"} · {formatCurrency(item.total_amount, item.currency)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rec-name">Name *</Label>
            <Input id="rec-name" value={form.name} maxLength={80} onChange={(event) => set("name", event.target.value)} placeholder="Monthly social media" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rec-client">Client *</Label>
            <Select value={form.client_id || NONE} onValueChange={(value) => { const next = clients.find((item) => item.id === value); setForm((current) => ({ ...current, client_id: value === NONE ? "" : value, currency: currencyForClient(next), client_tax_id: next?.tax_id || "" })); setError(""); }}>
              <SelectTrigger id="rec-client" aria-label="Client"><SelectValue placeholder="Choose a client" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Choose a client</SelectItem>
                {clients.map((item) => <SelectItem key={item.id} value={item.id}>{item.company_name || item.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {form.client_id && <p className="text-xs text-muted-foreground">Currency: {currencyLabel(currency)} ({currency})</p>}
          </div>
        </section>

        <section className="grid gap-3 rounded-xl border p-4" aria-labelledby="rec-items">
          <h2 id="rec-items" className="font-heading text-base font-semibold">Items</h2>
          {form.items.map((item, index) => (
            <div key={index} className="grid grid-cols-2 gap-2 border-b pb-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_5rem_6rem_8rem_2.75rem] sm:items-end sm:border-0 sm:pb-0">
              <div className="col-span-2 grid gap-1 sm:col-span-1"><Label htmlFor={`rec-item-${index}`} className="text-xs">Description</Label><Input id={`rec-item-${index}`} value={item.description} onChange={(event) => setItem(index, "description", event.target.value)} /></div>
              <div className="grid gap-1"><Label htmlFor={`rec-qty-${index}`} className="text-xs">Qty</Label><Input id={`rec-qty-${index}`} type="number" min="0" step="any" value={item.quantity} onChange={(event) => setItem(index, "quantity", event.target.value)} /></div>
              <div className="grid gap-1"><Label htmlFor={`rec-unit-${index}`} className="text-xs">Unit</Label><Input id={`rec-unit-${index}`} value={item.unit} onChange={(event) => setItem(index, "unit", event.target.value)} /></div>
              <div className="grid gap-1"><Label htmlFor={`rec-rate-${index}`} className="text-xs">Rate ({currencyLabel(currency)})</Label><Input id={`rec-rate-${index}`} type="number" min="0" step="any" value={item.rate} onChange={(event) => setItem(index, "rate", event.target.value)} /></div>
              <Button type="button" size="icon" variant="ghost" className="h-11 w-11" aria-label={`Remove item ${index + 1}`} disabled={form.items.length === 1} onClick={() => set("items", form.items.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => set("items", [...form.items, blankItem()])}><Plus className="mr-1 h-4 w-4" aria-hidden="true" />Add item</Button>
            <ServicePicker currency={currency} onPick={(item) => set("items", addOrFill(form.items, { ...item, quantity: text(item.quantity), rate: text(item.rate) }, blankItem()))} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label htmlFor="rec-discount">Discount %</Label><Input id="rec-discount" type="number" min="0" max="100" step="any" value={form.discount_percent} onChange={(event) => set("discount_percent", event.target.value)} /></div>
            <div className="flex items-center gap-2 pt-6"><Switch id="rec-tax" checked={form.tax_enabled} onCheckedChange={(on) => set("tax_enabled", on)} /><Label htmlFor="rec-tax">Tax</Label></div>
          </div>
          {form.tax_enabled && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor="rec-tax-type">Tax type</Label>
                <Select value={form.tax_type || NONE} onValueChange={(value) => set("tax_type", value === NONE ? "" : value)}>
                  <SelectTrigger id="rec-tax-type" aria-label="Tax type"><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent><SelectItem value={NONE}>Choose</SelectItem>{TAX_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="rec-tax-rate">Tax rate %</Label><Input id="rec-tax-rate" type="number" min="0" max="100" step="any" value={form.tax_rate} onChange={(event) => set("tax_rate", event.target.value)} /></div>
              {form.tax_type !== "vat" && <div className="grid gap-1.5"><Label htmlFor="rec-pos">Place of supply</Label><Input id="rec-pos" value={form.place_of_supply} onChange={(event) => set("place_of_supply", event.target.value)} /></div>}
            </div>
          )}
          <p className="text-sm">Each draft: <span className="font-semibold">{money(totals.total)}</span>{totals.tax ? ` (tax ${money(totals.tax)})` : ""}</p>
        </section>

        <section className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2" aria-labelledby="rec-repeat">
          <h2 id="rec-repeat" className="font-heading text-base font-semibold sm:col-span-2">Repeat</h2>
          <div className="grid gap-1.5"><Label htmlFor="rec-start">Start date *</Label><Input id="rec-start" type="date" value={form.start_date} onChange={(event) => set("start_date", event.target.value)} /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="rec-every">Repeat</Label>
            <Select value={form.repeat} onValueChange={(value) => set("repeat", value)}>
              <SelectTrigger id="rec-every" aria-label="Repeat"><SelectValue /></SelectTrigger>
              <SelectContent>{REPEATS.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rec-day">Day of month</Label>
            <Input id="rec-day" type="number" min="1" max="31" step="1" value={form.day_of_month} onChange={(event) => set("day_of_month", event.target.value)} />
            {Number(form.day_of_month) >= 29 && <p className="text-xs text-muted-foreground">Months without this day use their last day.</p>}
          </div>
          <div className="grid gap-1.5"><Label htmlFor="rec-due">Due days</Label><Input id="rec-due" type="number" min="0" step="1" value={form.due_days} onChange={(event) => set("due_days", event.target.value)} /></div>
          <fieldset className="grid gap-2 sm:col-span-2">
            <legend className="text-sm font-medium">Ends</legend>
            <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="rec-ends" checked={form.until_stopped} onChange={() => set("until_stopped", true)} />Until stopped</label>
            <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="rec-ends" checked={!form.until_stopped} onChange={() => set("until_stopped", false)} />On a date</label>
            {!form.until_stopped && <Input aria-label="End date" type="date" className="max-w-xs" value={form.end_date} onChange={(event) => set("end_date", event.target.value)} />}
          </fieldset>
        </section>

        <section className="grid gap-3 rounded-xl border p-4" aria-label="Notes and terms">
          <div className="grid gap-1.5"><Label htmlFor="rec-notes">Notes</Label><Textarea id="rec-notes" rows={2} value={form.notes} onChange={(event) => set("notes", event.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="rec-terms">Terms</Label><Textarea id="rec-terms" rows={2} value={form.terms} onChange={(event) => set("terms", event.target.value)} /></div>
        </section>

        <div className="flex gap-2">
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save recurring invoice"}</Button>
          <Button asChild variant="outline"><Link to="/recurring-invoices">Cancel</Link></Button>
        </div>
      </div>
    </div>
  );
}
