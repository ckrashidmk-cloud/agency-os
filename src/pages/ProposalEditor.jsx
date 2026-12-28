import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useLookups } from "@/hooks/useLookups";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import PageHeader from "@/components/PageHeader";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import { LoadErrorPanel, ListSkeleton } from "@/components/LoadingState";
import { AlertTriangle, ArrowLeft, ArrowRightCircle, FileDown, Plus, Save, Send, Trash2, Copy } from "lucide-react";
import { currencyCode, currencyLabel, formatCurrency, formatDate } from "@/lib/format";
import { currencyForClient, recordCurrency } from "@/lib/money";
import { localDateString } from "@/lib/income";
import {
  PROPOSAL_SECTIONS, PROPOSAL_STATUSES, PROPOSAL_VALID_DAYS, addDays, advanceAmount, effectiveStatus,
  isPastValidUntil, makeLineItem, nextProposalNumber, proposalTotals, readFullProposal,
} from "@/lib/proposals";
import { convertProposal, createAdvanceInvoice } from "@/lib/proposalConvert";
import { noticeStaleBuild } from "@/lib/staleBuild";
import ServicePicker, { addOrFill } from "@/components/services/ServicePicker";
import { setLeadStage } from "@/lib/leadActions";

const NO_CLIENT = "__none__";
const SECTION_KEYS = PROPOSAL_SECTIONS.map((section) => section.key);
// Statuses chosen by hand; "converted" is set only by Convert.
const EDITABLE_STATUSES = PROPOSAL_STATUSES.filter((status) => status !== "converted");
const label = (status) => status.charAt(0).toUpperCase() + status.slice(1);

function blankForm(settings, today = localDateString()) {
  return {
    proposal_number: "",
    title: "",
    client_id: "",
    // A proposal made from a lead, before the lead became a client.
    lead_id: "",
    status: "draft",
    issue_date: today,
    valid_until: addDays(today, PROPOSAL_VALID_DAYS),
    follow_up_date: "",
    items: [makeLineItem()],
    discount_percent: "",
    tax_enabled: false,
    tax_percent: "",
    advance_percent: "",
    ...Object.fromEntries(SECTION_KEYS.map((key) => [key, ""])),
    terms: settings?.proposal_default_terms || "",
    currency: "",
  };
}

function formFrom(record) {
  const proposal = readFullProposal(record);
  return {
    ...blankForm(),
    ...Object.fromEntries(Object.keys(blankForm()).map((key) => [key, proposal[key] ?? blankForm()[key]])),
    items: proposal.items,
    tax_enabled: Boolean(proposal.tax_enabled),
    discount_percent: proposal.discount_percent ?? "",
    tax_percent: proposal.tax_percent ?? "",
    advance_percent: proposal.advance_percent ?? "",
    // Older proposals have no currency and keep the workspace currency.
    currency: proposal.currency || "",
  };
}

/** The fields copied into or out of a template: no client, number, dates or status. */
function templateFields(form) {
  return {
    title: form.title,
    items: form.items.map(makeLineItem),
    discount_percent: form.discount_percent,
    tax_enabled: form.tax_enabled,
    tax_percent: form.tax_percent,
    advance_percent: form.advance_percent,
    ...Object.fromEntries(SECTION_KEYS.map((key) => [key, form[key] || ""])),
  };
}

const isNumberTaken = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");

export default function ProposalEditor() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { settings } = useWorkspaceSettings();
  const lookups = useLookups();
  const clients = lookups.clients || [];

  const [record, setRecord] = useState(null);
  const [form, setForm] = useState(() => blankForm(settings));
  const [loading, setLoading] = useState(!isNew || Boolean(searchParams.get("template")) || Boolean(searchParams.get("lead")));
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [numberNote, setNumberNote] = useState("");
  const [lead, setLead] = useState(null);

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      if (isNew) {
        const templateId = searchParams.get("template");
        const template = templateId ? await db.entities.Proposal.get(templateId) : null;
        const leadId = searchParams.get("lead");
        const fromLead = leadId ? await db.entities.Lead.get(leadId) : null;
        if (leadId && !fromLead) throw new Error("That lead was not found. It may have been deleted.");
        const leadValue = fromLead ? await db.entities.LeadValue.get(fromLead.id).catch(() => null) : null;
        setRecord(null);
        setLead(fromLead);
        setForm({
          ...blankForm(settings),
          ...(template ? templateFields(formFrom(template)) : {}),
          ...(fromLead ? {
            lead_id: fromLead.id,
            client_id: fromLead.client_id || "",
            title: template?.title || [fromLead.service, fromLead.company || fromLead.name].filter(Boolean).join(" for ") || "Proposal",
            currency: fromLead.client_id ? "" : leadValue?.currency || "",
          } : {}),
        });
      } else {
        const found = await db.entities.Proposal.get(id);
        if (!found) throw new Error("This proposal was not found. It may have been deleted.");
        setRecord(found);
        setForm(formFrom(found));
        setLead(found.lead_id && !found.client_id ? await db.entities.Lead.get(found.lead_id).catch(() => null) : null);
      }
    } catch (loadFailure) {
      console.error("Proposal load failed:", loadFailure);
      setLoadError(loadFailure.message || "The proposal could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [id]);

  const set = (key, value) => { setError(""); setForm((current) => ({ ...current, [key]: value })); };
  const setItem = (index, key, value) => set("items", form.items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));

  // A saved proposal keeps its currency; a new one takes the client's.
  const currency = record?.id
    ? recordCurrency(record)
    : !form.client_id && form.lead_id && form.currency ? form.currency : currencyForClient(clients.find((client) => client.id === form.client_id));
  const totals = useMemo(() => proposalTotals(form), [form]);
  const money = (value) => formatCurrency(value, currency);
  const status = form.status;
  const shownStatus = effectiveStatus({ ...form, status });
  const isTemplate = Boolean(record?.is_template);
  const isConverted = status === "converted";
  const pastValid = !isTemplate && (status === "draft" || status === "sent") && isPastValidUntil(form);

  const validate = () => {
    if (!form.title.trim()) return "Enter a title.";
    if (!isTemplate && !form.client_id && !form.lead_id) return "Choose a client.";
    if (!form.items.length || form.items.some((item) => !String(item.description).trim())) return "Give every line item a description.";
    if (form.items.some((item) => Number(item.quantity) < 0 || Number(item.rate) < 0)) return "Quantities and rates cannot be negative.";
    for (const key of ["discount_percent", "tax_percent", "advance_percent"]) {
      const value = form[key];
      if (value !== "" && value != null && (!(Number(value) >= 0) || Number(value) > 100)) return "Percentages must be between 0 and 100.";
    }
    if (form.valid_until && form.issue_date && form.valid_until < form.issue_date) return "Valid until cannot be before the issue date.";
    return "";
  };

  const buildData = (overrides = {}) => {
    const next = { ...form, ...overrides };
    const { lines, subtotal, discount, tax, total } = proposalTotals(next);
    const percentOrNull = (value) => (value === "" || value == null ? null : Number(value));
    return {
      proposal_number: next.proposal_number || null,
      title: next.title.trim(),
      client_id: next.client_id || null,
      lead_id: next.lead_id || null,
      status: next.status,
      issue_date: next.issue_date || null,
      valid_until: next.valid_until || null,
      follow_up_date: next.follow_up_date || null,
      items: lines.map((line) => ({ description: String(line.description).trim(), quantity: Number(line.quantity) || 0, rate: Number(line.rate) || 0, amount: line.amount })),
      discount_percent: percentOrNull(next.discount_percent),
      tax_enabled: Boolean(next.tax_enabled),
      tax_percent: next.tax_enabled ? percentOrNull(next.tax_percent) : null,
      advance_percent: percentOrNull(next.advance_percent),
      ...Object.fromEntries(SECTION_KEYS.map((key) => [key, next[key] || ""])),
      subtotal, discount_amount: discount, tax_amount: tax, total,
      // `value` stays in step with the total for older readers.
      value: total,
      ...(record?.id ? {} : { currency }),
      ...overrides,
    };
  };

  /** Save the proposal; numbers it first if it has none. Returns the saved record, or null. */
  const save = async (overrides = {}) => {
    const message = validate();
    if (message) { setError(message); return null; }
    setSaving(true);
    setError("");
    try {
      let data = buildData(overrides);
      let numbered = false;
      if (!isTemplate && !data.proposal_number) {
        const number = await nextProposalNumber();
        if (number) { data = { ...data, proposal_number: number }; numbered = true; setNumberNote(""); }
        else setNumberNote("Proposal numbers are not set up in the database yet (migration 20270102000000_proposal_numbers.sql), so this proposal was saved without a number. It gets one the next time it is saved after that.");
      }
      let saved;
      try {
        // Only what changed since it was opened (or last saved), on top of the latest copy.
        saved = record?.id ? await db.entities.Proposal.update(record.id, data, { base: record }) : await db.entities.Proposal.create(data);
      } catch (saveError) {
        // Someone else took the number at the same moment: take the next one, once.
        if (!numbered || !isNumberTaken(saveError)) throw saveError;
        data = { ...data, proposal_number: await nextProposalNumber() };
        saved = record?.id ? await db.entities.Proposal.update(record.id, data, { base: record }) : await db.entities.Proposal.create(data);
      }
      setRecord(saved);
      setForm(formFrom(saved));
      if (!record?.id) navigate(`/proposals/${saved.id}`, { replace: true });
      return saved;
    } catch (saveError) {
      console.error("Proposal save failed:", saveError);
      setError(saveError?.message || "The proposal could not be saved. Please try again.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    const saved = await save();
    if (saved) toast({ title: isTemplate ? "Template saved" : "Proposal saved", description: saved.proposal_number || saved.title });
  };

  const markAsSent = async () => {
    const saved = await save({ status: "sent", sent_date: localDateString() });
    if (saved) toast({ title: "Marked as sent", description: `Sent on ${formatDate(saved.sent_date)}.` });
    // The lead it came from moves to "Proposal sent", unless it is further along.
    if (saved?.lead_id) {
      try {
        const source = await db.entities.Lead.get(saved.lead_id);
        if (source && ["new", "contacted", "meeting"].includes(source.stage || "new")) await setLeadStage(source, "proposal_sent");
      } catch (leadError) {
        console.warn("The lead's stage could not be updated:", leadError?.message || leadError);
      }
    }
  };

  const extendValidity = () => {
    const today = localDateString();
    set("valid_until", addDays(today, PROPOSAL_VALID_DAYS));
  };

  const saveAsTemplate = async () => {
    const message = form.title.trim() ? "" : "Enter a title for the template.";
    if (message) { setError(message); return; }
    setBusy("template");
    try {
      await db.entities.Proposal.create({ ...templateFields(buildData()), is_template: true, status: "draft" });
      toast({ title: "Template saved", description: `“${form.title.trim()}” can be used for new proposals.` });
    } catch (templateError) {
      setError(templateError?.message || "The template could not be saved.");
    } finally {
      setBusy("");
    }
  };

  const downloadPdf = async () => {
    const message = validate();
    if (message) { setError(message); return; }
    setBusy("pdf");
    try {
      const [{ buildProposalPdf }, { agencyDetails }, { loadLogo }] = await Promise.all([
        import("@/lib/proposalPdf"), import("@/lib/invoicePdf"), import("@/lib/pdfAssets"),
      ]);
      const agency = agencyDetails();
      const logo = await loadLogo(agency.logoUrl);
      if (agency.logoUrl && !logo) toast({ title: "Logo left out", description: "The logo could not be loaded, so the PDF was made without it." });
      const data = { ...buildData(), currency };
      const client = clients.find((item) => item.id === form.client_id)
        || (lead ? { company_name: lead.company || lead.name, contact_person: lead.company ? lead.name : "", email: lead.email, phone: lead.phone } : undefined);
      buildProposalPdf(data, client, agency, { logo }).save(`${data.proposal_number || "proposal"}.pdf`);
    } catch (pdfError) {
      console.error("Proposal PDF failed:", pdfError);
      if (noticeStaleBuild(pdfError)) return;
      toast({ title: "Could not make the PDF", description: pdfError?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy("");
    }
  };

  const convert = async () => {
    if (busy) return;
    if (!(await confirmAction({
      title: `Convert “${form.title}” into a project?`,
      description: `An active project is created with the scope and a budget of ${money(totals.total)}, and the proposal is marked converted.`,
      confirmLabel: "Convert to project",
    }))) return;
    // Save first, so the project is made from what is on screen and stored.
    const saved = await save();
    if (!saved) return;
    setBusy("convert");
    try {
      const { project, created } = await convertProposal(readFullProposal(saved));
      const refreshed = await db.entities.Proposal.get(saved.id);
      setRecord(refreshed);
      setForm(formFrom(refreshed));
      toast({ title: created ? "Project created" : "Project already created", description: project.name });
      await offerAdvanceInvoice(refreshed, project);
    } catch (convertError) {
      console.error("Proposal convert failed:", convertError);
      toast({ title: "Could not convert the proposal", description: convertError?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy("");
    }
  };

  const offerAdvanceInvoice = async (proposal, project) => {
    const amount = advanceAmount(proposal);
    if (!(amount > 0) || proposal.advance_invoice_id) return;
    if (!(await confirmAction({
      title: "Create a draft advance invoice?",
      description: `${Number(proposal.advance_percent)}% of ${money(proposal.total)} is ${money(amount)}. The invoice is saved as a draft for you to check and send.`,
      confirmLabel: "Create draft invoice",
      cancelLabel: "Not now",
    }))) return;
    try {
      const { invoice, created } = await createAdvanceInvoice(proposal, project);
      const refreshed = await db.entities.Proposal.get(proposal.id);
      setRecord(refreshed);
      setForm(formFrom(refreshed));
      toast({ title: created ? "Draft advance invoice created" : "Advance invoice already created", description: invoice.invoice_number });
    } catch (invoiceError) {
      toast({ title: "Could not create the advance invoice", description: invoiceError?.message || "Please try again.", variant: "destructive" });
    }
  };

  const advanceInvoiceAgain = async () => {
    setBusy("invoice");
    try {
      const project = record.project_id ? await db.entities.Project.get(record.project_id) : null;
      await offerAdvanceInvoice(record, project);
    } finally {
      setBusy("");
    }
  };

  if (loading) return <div><PageHeader title={isNew ? "New proposal" : "Proposal"} /><ListSkeleton rows={6} label="Loading the proposal" /></div>;
  if (loadError) {
    return (
      <div>
        <PageHeader title="Proposal" />
        <LoadErrorPanel what="the proposal" onRetry={load} retrying={loading} />
        <Button asChild variant="link" className="mt-2 px-0"><Link to="/proposals">Back to proposals</Link></Button>
      </div>
    );
  }

  const readOnly = isConverted;
  const title = isTemplate ? "Proposal template" : record?.id ? (form.proposal_number || "Proposal (not numbered yet)") : "New proposal";

  return (
    <div className="max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2">
        <Link to="/proposals"><ArrowLeft className="mr-1 h-4 w-4" /> Proposals</Link>
      </Button>
      <PageHeader
        title={title}
        description={isTemplate ? "Used to start new proposals. It has no client, number or dates." : form.title || "Prices, scope and terms for a client"}
        action={!isTemplate && record?.id ? <StatusBadge status={shownStatus} /> : null}
      />

      {pastValid && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">This proposal expired on {formatDate(form.valid_until)}. Extend the date before sending it again.</span>
          <Button type="button" size="sm" variant="outline" onClick={extendValidity} disabled={readOnly}>Extend by {PROPOSAL_VALID_DAYS} days</Button>
        </div>
      )}
      {isConverted && (
        <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
          Converted to a project{record?.converted_at ? ` on ${formatDate(record.converted_at)}` : ""}. It can no longer be edited.
          {record?.project_id && <> <Link className="font-medium underline" to="/projects">Open projects</Link></>}
          {record?.advance_invoice_id && <> · <Link className="font-medium underline" to="/invoices">Open the advance invoice</Link></>}
        </div>
      )}
      {numberNote && <p role="status" className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">{numberNote}</p>}

      <fieldset disabled={readOnly || saving} className="grid gap-6">
        <section aria-labelledby="proposal-details" className="grid gap-4 rounded-xl border p-4 sm:p-5">
          <h2 id="proposal-details" className="font-heading text-base font-semibold">Details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-number">Proposal number</Label>
              <Input id="proposal-number" value={form.proposal_number || ""} placeholder={isTemplate ? "Templates have no number" : "Given when first saved"} readOnly disabled />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-title">Title *</Label>
              <Input id="proposal-title" value={form.title} onChange={(event) => set("title", event.target.value)} placeholder="2027 desk calendar design" maxLength={200} />
            </div>
            {!isTemplate && form.lead_id && !form.client_id && (
              <div className="grid gap-1.5">
                <Label>For lead</Label>
                <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <Link className="font-medium text-primary hover:underline" to={`/leads?lead=${form.lead_id}`}>{lead ? lead.company || lead.name : "Open the lead"}</Link>
                  <span className="block text-xs text-muted-foreground">The client is added when the lead is won. Currency: <strong>{currency}</strong>.</span>
                </p>
              </div>
            )}
            {!isTemplate && !(form.lead_id && !form.client_id) && (
              <div className="grid gap-1.5">
                <Label>Client *</Label>
                <Select value={form.client_id || NO_CLIENT} onValueChange={(value) => set("client_id", value === NO_CLIENT ? "" : value)} disabled={readOnly}>
                  <SelectTrigger aria-label="Client"><SelectValue placeholder="Choose a client" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_CLIENT}>Choose a client…</SelectItem>
                    {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name || "Unnamed client"}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Currency: <strong>{currency}</strong>{record?.id ? " (kept from when this proposal was created)" : form.client_id ? " (from the client)" : " (workspace currency)"}</p>
              </div>
            )}
            {!isTemplate && (
              <div className="grid gap-1.5">
                <Label>Status</Label>
                <Select value={status} onValueChange={(value) => set("status", value)} disabled={readOnly}>
                  <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(isConverted ? PROPOSAL_STATUSES : EDITABLE_STATUSES).map((item) => <SelectItem key={item} value={item}>{label(item)}</SelectItem>)}
                  </SelectContent>
                </Select>
                {record?.sent_date && <p className="text-xs text-muted-foreground">Sent on {formatDate(record.sent_date)}</p>}
              </div>
            )}
            {!isTemplate && <>
              <div className="grid gap-1.5">
                <Label htmlFor="proposal-issue-date">Issue date</Label>
                <Input id="proposal-issue-date" type="date" value={form.issue_date} onChange={(event) => {
                  const issue = event.target.value;
                  // A new proposal's valid-until follows the issue date until it is changed by hand.
                  setForm((current) => ({ ...current, issue_date: issue, valid_until: !record?.id && current.valid_until === addDays(current.issue_date, PROPOSAL_VALID_DAYS) && issue ? addDays(issue, PROPOSAL_VALID_DAYS) : current.valid_until }));
                }} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="proposal-valid-until">Valid until</Label>
                <Input id="proposal-valid-until" type="date" value={form.valid_until} onChange={(event) => set("valid_until", event.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="proposal-follow-up">Follow-up date</Label>
                <Input id="proposal-follow-up" type="date" value={form.follow_up_date || ""} onChange={(event) => set("follow_up_date", event.target.value)} />
              </div>
            </>}
          </div>
        </section>

        <section aria-labelledby="proposal-items" className="grid gap-3 rounded-xl border p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 id="proposal-items" className="font-heading text-base font-semibold">Line items</h2>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <ServicePicker currency={currency} onPick={(item) => set("items", addOrFill(form.items, makeLineItem({ description: item.description, quantity: item.quantity, rate: item.rate }), makeLineItem()))} />
              <Button type="button" size="sm" variant="outline" onClick={() => set("items", [...form.items, makeLineItem()])}><Plus className="mr-1 h-3 w-3" /> Add item</Button>
            </div>
          </div>
          <div className="hidden grid-cols-[minmax(0,1fr)_5rem_8rem_8rem_2.75rem] gap-2 text-xs font-medium text-muted-foreground sm:grid" aria-hidden="true">
            <span>Description</span><span>Qty</span><span>Rate ({currencyLabel(currency)})</span><span className="text-right">Amount</span><span />
          </div>
          {form.items.map((item, index) => (
            <div key={index} className="grid grid-cols-2 gap-2 border-b pb-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_5rem_8rem_8rem_2.75rem] sm:items-center sm:border-0 sm:pb-0">
              <Input className="col-span-2 sm:col-span-1" aria-label={`Item ${index + 1} description`} value={item.description} onChange={(event) => setItem(index, "description", event.target.value)} placeholder="Calendar design, 14 pages" />
              <Input aria-label={`Item ${index + 1} quantity`} type="number" min="0" step="any" inputMode="decimal" value={item.quantity} onChange={(event) => setItem(index, "quantity", event.target.value)} />
              <Input aria-label={`Item ${index + 1} rate`} type="number" min="0" step="any" inputMode="decimal" value={item.rate} onChange={(event) => setItem(index, "rate", event.target.value)} />
              <p className="self-center text-right text-sm font-medium" aria-label={`Item ${index + 1} amount`}>{money(totals.lines[index]?.amount || 0)}</p>
              <Button type="button" size="icon" variant="ghost" aria-label={`Remove item ${index + 1}`} disabled={form.items.length === 1} onClick={() => set("items", form.items.filter((_, i) => i !== index))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}

          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-discount">Discount % <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="proposal-discount" type="number" min="0" max="100" step="any" value={form.discount_percent} onChange={(event) => set("discount_percent", event.target.value)} placeholder="0" />
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="proposal-tax">Tax %</Label>
                <Switch checked={Boolean(form.tax_enabled)} onCheckedChange={(checked) => set("tax_enabled", checked)} aria-label="Add tax" />
              </div>
              <Input id="proposal-tax" type="number" min="0" max="100" step="any" value={form.tax_percent} onChange={(event) => set("tax_percent", event.target.value)} placeholder={form.tax_enabled ? "18" : "Off"} disabled={!form.tax_enabled || readOnly} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="proposal-advance">Advance %</Label>
              <Input id="proposal-advance" type="number" min="0" max="100" step="any" value={form.advance_percent} onChange={(event) => set("advance_percent", event.target.value)} placeholder="50" />
            </div>
          </div>

          <dl className="ml-auto grid w-full max-w-xs gap-1 text-sm" aria-label="Totals">
            <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd>{money(totals.subtotal)}</dd></div>
            {totals.discount > 0 && <div className="flex justify-between"><dt className="text-muted-foreground">Discount ({Number(form.discount_percent)}%)</dt><dd>− {money(totals.discount)}</dd></div>}
            {form.tax_enabled && <div className="flex justify-between"><dt className="text-muted-foreground">Tax ({Number(form.tax_percent) || 0}%)</dt><dd>{money(totals.tax)}</dd></div>}
            <div className="flex justify-between border-t pt-1 text-base font-semibold"><dt>Total</dt><dd data-testid="proposal-total">{money(totals.total)}</dd></div>
            {Number(form.advance_percent) > 0 && <div className="flex justify-between text-muted-foreground"><dt>Advance ({Number(form.advance_percent)}%)</dt><dd>{money(advanceAmount({ ...form, total: totals.total }))}</dd></div>}
          </dl>
        </section>

        <section aria-labelledby="proposal-sections" className="grid gap-4 rounded-xl border p-4 sm:p-5">
          <h2 id="proposal-sections" className="font-heading text-base font-semibold">Scope and terms</h2>
          {PROPOSAL_SECTIONS.map((section) => (
            <div key={section.key} className="grid gap-1.5">
              <Label htmlFor={`proposal-${section.key}`}>{section.label}</Label>
              {section.rows > 1
                ? <Textarea id={`proposal-${section.key}`} rows={section.rows} maxLength={5000} value={form[section.key] || ""} onChange={(event) => set(section.key, event.target.value)} />
                : <Input id={`proposal-${section.key}`} maxLength={300} value={form[section.key] || ""} onChange={(event) => set(section.key, event.target.value)} placeholder={section.key === "delivery_time" ? "10 working days after content is received" : "2 rounds"} />}
            </div>
          ))}
        </section>
      </fieldset>

      {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}

      <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur max-md:bottom-20">
        {!readOnly && <Button onClick={handleSave} disabled={saving || Boolean(busy)}><Save className="mr-2 h-4 w-4" />{saving ? "Saving…" : isTemplate ? "Save template" : "Save"}</Button>}
        {!isTemplate && !readOnly && (status === "draft" || shownStatus === "expired") && (
          <Button variant="outline" onClick={markAsSent} disabled={saving || Boolean(busy) || pastValid} title={pastValid ? "Extend the valid-until date first" : undefined}>
            <Send className="mr-2 h-4 w-4" /> Mark as sent
          </Button>
        )}
        {!isTemplate && record?.id && status === "approved" && (
          <Button onClick={convert} disabled={saving || Boolean(busy)}>
            <ArrowRightCircle className="mr-2 h-4 w-4" />{busy === "convert" ? "Converting…" : "Convert to project"}
          </Button>
        )}
        {isConverted && !record?.advance_invoice_id && Number(record?.advance_percent) > 0 && (
          <Button variant="outline" onClick={advanceInvoiceAgain} disabled={Boolean(busy)}>Create advance invoice</Button>
        )}
        {!isTemplate && <Button variant="outline" onClick={downloadPdf} disabled={Boolean(busy)}><FileDown className="mr-2 h-4 w-4" />{busy === "pdf" ? "Making PDF…" : "Download PDF"}</Button>}
        {!isTemplate && <Button variant="ghost" onClick={saveAsTemplate} disabled={Boolean(busy) || saving}><Copy className="mr-2 h-4 w-4" />Save as template</Button>}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Amounts are in {currency}{currency !== currencyCode() ? `, not the workspace currency (${currencyCode()})` : ""}.</p>
    </div>
  );
}
