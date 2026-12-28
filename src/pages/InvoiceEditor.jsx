import React, { useEffect, useMemo, useRef, useState } from "react";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import { LoadErrorPanel, ListSkeleton } from "@/components/LoadingState";
import UnsavedChangesBar, { useLeaveGuard } from "@/components/UnsavedChangesBar";
import ExchangeRateFields from "@/components/ExchangeRateFields";
import ClientDialog from "@/components/clients/ClientDialog";
import InvoicePreview from "@/components/invoices/InvoicePreview";
import InvoicePayments from "@/components/invoices/InvoicePayments";
import { usePaymentActions } from "@/components/invoices/usePaymentActions";
import ConvertAdvanceDialog from "@/components/invoices/ConvertAdvanceDialog";
import ServicePicker, { addOrFill } from "@/components/services/ServicePicker";
import UnbilledTimePanel from "@/components/invoices/UnbilledTimePanel";
import { TimeProblemError, syncInvoicedTime, timeIdsOnLines, timeLinesWithoutRate, timeProblemMessage, timeProblems } from "@/lib/invoicedTime";
import { convertProblem, unrecordedAdvance } from "@/lib/advanceConvert";
import { canReviseOrCancel, deleteDraftConfirmation, deleteDraftInvoice } from "@/lib/invoiceActions";
import { blankSchedulePart, canTakePayments, invoicePaymentState, scheduleFromForm, scheduleProblem, scheduleToForm } from "@/lib/payments";
import { AlertTriangle, ArrowLeft, ArrowRightLeft, Ban, CheckCircle2, Copy, Eye, FileDown, FilePlus2, Lock, Pencil, Plus, Send, Star, Trash2 } from "lucide-react";
import { currencyCode, formatCurrency, formatDate, nowISO, todayISO } from "@/lib/format";
import { currencyForClient, exchangeFields, recordCurrency } from "@/lib/money";
import { privateSettingsService } from "@/lib/privateSettingsService";
import { agencyDetails, invoiceDocument } from "@/lib/invoiceDocument";
import {
  DEFAULT_DUE_DAYS, INVOICE_TYPES, NumberingNotReadyError, STARTER_TEMPLATES, TAX_TYPES,
  displayNumber, dueDateFor, hasTypedItems, invoiceTotals, isLocked, isNumberTaken,
  makeInvoiceItem, nextInvoiceNumber, storedTotals, templateFields,
} from "@/lib/invoices";
import { noticeStaleBuild } from "@/lib/staleBuild";

const NO_CLIENT = "__none__";
const NO_PROJECT = "__none__";
const ADD_CLIENT = "__add__";
// An invoice in another currency needs an exchange rate once it leaves draft.
const RATE_STATUSES = ["sent", "viewed", "paid", "overdue"];

/** Whole days from one "yyyy-MM-dd" date to another, or "" (older invoices store only a due date). */
const daysBetween = (from, to) => {
  if (!from || !to) return "";
  const utc = (date) => {
    const [year, month, day] = String(date).slice(0, 10).split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };
  const days = Math.round((utc(to) - utc(from)) / 86400000);
  return days >= 0 ? days : "";
};
const textOf = (value) => (value === null || value === undefined ? "" : String(value));

function blankForm() {
  return {
    invoice_type: "invoice",
    purpose: "",
    template_id: "",
    template_name: "",
    invoice_number: "",
    client_id: "",
    project_id: "",
    issue_date: todayISO(),
    due_days: String(DEFAULT_DUE_DAYS),
    items: [makeInvoiceItem()],
    discount_percent: "",
    tax_enabled: false,
    tax_type: "",
    tax_rate: "",
    place_of_supply: "",
    client_tax_id: "",
    advance_percent: "",
    advance_paid: "",
    notes: "",
    terms: "",
    currency: "",
    rate: "",
    base: "",
    revises_invoice_id: "",
    from_proforma_id: "",
    payment_schedule: [],
    // Not saved: an advance on the invoice this copies that is not a payment.
    source_advance: 0,
  };
}

/** The form for a saved invoice or template. Older invoices keep their own values. */
function formFromRecord(record) {
  const totals = storedTotals(record);
  return {
    ...blankForm(),
    invoice_type: record.invoice_type || "invoice",
    purpose: record.purpose || "",
    template_id: record.template_id || "",
    template_name: record.template_name || "",
    invoice_number: record.invoice_number || "",
    client_id: record.client_id || "",
    project_id: record.project_id || "",
    issue_date: record.issue_date || (record.is_template ? "" : todayISO()),
    due_days: record.due_days != null ? String(record.due_days) : textOf(daysBetween(record.issue_date, record.due_date)),
    items: totals.lines.map(makeInvoiceItem).map((item) => ({ ...item, quantity: textOf(item.quantity), rate: textOf(item.rate) })),
    discount_percent: textOf(record.discount_percent),
    tax_enabled: Boolean(record.tax_enabled),
    tax_type: record.tax_type || "",
    tax_rate: textOf(record.tax_rate),
    place_of_supply: record.place_of_supply || "",
    client_tax_id: record.client_tax_id || "",
    advance_percent: textOf(record.advance_percent),
    advance_paid: record.advance_paid ? String(record.advance_paid) : "",
    notes: record.notes || "",
    terms: record.terms || "",
    currency: record.currency || "",
    rate: record.exchange_rate ? String(record.exchange_rate) : "",
    base: record.base_amount ? String(record.base_amount) : "",
    revises_invoice_id: record.revises_invoice_id || "",
    from_proforma_id: record.from_proforma_id || "",
    payment_schedule: scheduleToForm(record.payment_schedule),
  };
}

/** A template's contents put into the form; the client, dates and number stay. */
function applyTemplate(form, template) {
  const fields = templateFields(template);
  return {
    ...form,
    invoice_type: fields.invoice_type,
    purpose: fields.purpose || template.name || template.template_name || "",
    template_id: template.starter ? "" : template.id || "",
    items: (fields.items.length ? fields.items : [makeInvoiceItem()]).map((item) => ({ ...makeInvoiceItem(item), quantity: textOf(item.quantity), rate: textOf(item.rate) })),
    due_days: fields.due_days != null ? String(fields.due_days) : form.due_days,
    advance_percent: textOf(fields.advance_percent),
    discount_percent: textOf(fields.discount_percent),
    tax_enabled: fields.tax_enabled,
    tax_type: fields.tax_type,
    tax_rate: textOf(fields.tax_rate),
    notes: fields.notes,
    terms: fields.terms,
    // Templates keep "days after the issue date"; the dates follow this invoice's issue date.
    payment_schedule: scheduleToForm(fields.payment_schedule),
  };
}

/** A copy of an invoice: never its number, dates or status. */
function copyOf(source, mode) {
  const form = formFromRecord(source);
  return {
    ...form,
    invoice_number: "",
    issue_date: todayISO(),
    // A copy never deducts the original's advance: it is not a payment, so it would
    // vanish when the original is cancelled. "Convert to payment" handles it.
    advance_paid: "",
    source_advance: mode === "revise" ? unrecordedAdvance(source) : 0,
    invoice_type: mode === "invoice" ? "invoice" : form.invoice_type,
    rate: "",
    base: "",
    revises_invoice_id: mode === "revise" ? source.id : "",
    from_proforma_id: mode === "invoice" ? source.id : "",
    // A revised copy and an invoice from a proforma keep the original's currency.
    currency: recordCurrency(source),
    template_name: "",
    // A copy is its own invoice: no link to a template, and no dates of the original.
    template_id: "",
    payment_schedule: form.payment_schedule.map((part) => ({ ...part, due_date: "" })),
    // A duplicate bills no time; a revised copy keeps it (the database moves it when the original is cancelled).
    items: mode === "revise" ? form.items : form.items.map(({ time_log_ids, ...item }) => item), // eslint-disable-line no-unused-vars
  };
}

const percentOrNull = (value) => (value === "" || value == null ? null : Number(value));

/** A small dialog that asks for one piece of text (a template name or a cancel reason). */
function AskTextDialog({ ask, onClose }) {
  const [value, setValue] = useState("");
  useEffect(() => { setValue(ask?.initial || ""); }, [ask]);
  if (!ask) return null;
  const submit = (event) => {
    event.preventDefault();
    if (!value.trim()) return;
    ask.resolve(value.trim());
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) { ask.resolve(null); onClose(); } }}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{ask.title}</DialogTitle>
            {ask.description && <DialogDescription>{ask.description}</DialogDescription>}
          </DialogHeader>
          <div className="my-4 grid gap-1.5">
            <Label htmlFor="ask-text">{ask.label}</Label>
            {ask.multiline
              ? <Textarea id="ask-text" rows={3} maxLength={500} value={value} onChange={(event) => setValue(event.target.value)} autoFocus />
              : <Input id="ask-text" maxLength={120} value={value} onChange={(event) => setValue(event.target.value)} autoFocus />}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => { ask.resolve(null); onClose(); }}>Cancel</Button>
            <Button type="submit" variant={ask.destructive ? "destructive" : "default"} disabled={!value.trim()}>{ask.confirmLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children, id }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-4 sm:p-5">
      <h2 id={id} className="mb-3 font-heading text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export default function InvoiceEditor() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { settings } = useWorkspaceSettings();
  const lookups = useLookups();
  const [createdClients, setCreatedClients] = useState([]);
  const clients = useMemo(() => [...(lookups.clients || []), ...createdClients.filter((client) => !(lookups.clients || []).some((item) => item.id === client.id))], [lookups.clients, createdClients]);
  const projects = lookups.projects || [];

  const [record, setRecord] = useState(null);
  const [form, setForm] = useState(blankForm);
  const [baseline, setBaseline] = useState(blankForm);
  const [templates, setTemplates] = useState([]);
  const [bank, setBank] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [clientDialogOpen, setClientDialogOpen] = useState(false);
  const [ask, setAsk] = useState(null);
  const [payments, setPayments] = useState([]);
  const [paymentsError, setPaymentsError] = useState("");
  const [converting, setConverting] = useState(false);
  const leaving = useRef(false);

  const askText = (options) => new Promise((resolve) => setAsk({ ...options, resolve }));

  // Payments are Income records linked to this invoice.
  const loadPayments = async (invoiceId = record?.id) => {
    if (!invoiceId) return;
    try {
      const result = await db.entities.Income.filter({ invoice_id: invoiceId });
      setPayments(result.items || []);
      setPaymentsError("");
    } catch (paymentsFailure) {
      console.error("Payments load failed:", paymentsFailure);
      setPaymentsError("The payments could not be loaded, so the balance may be wrong. Recording a payment is turned off until they load.");
    }
  };

  /** After a payment changes: the database may have updated the invoice's status. */
  const refreshAfterPayment = async () => {
    const fresh = await db.entities.Invoice.get(record.id).catch(() => null);
    if (fresh) setRecord(fresh);
    await loadPayments(record.id);
  };

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      // Templates only fill the purpose list: a failure there must not stop the page.
      const saved = await db.entities.Invoice.filter({ is_template: true }).then((result) => result.items || []).catch((templateError) => {
        console.error("Invoice templates load failed:", templateError);
        return [];
      });
      setTemplates(saved);
      let found = null;
      let next;
      if (isNew) {
        const copyId = searchParams.get("copy");
        if (copyId) {
          const source = await db.entities.Invoice.get(copyId);
          if (!source) throw new Error("The invoice to copy was not found. It may have been deleted.");
          next = copyOf(source, searchParams.get("mode") || "duplicate");
        } else {
          next = blankForm();
          const templateId = searchParams.get("template");
          const chosen = templateId
            ? [...STARTER_TEMPLATES, ...saved].find((template) => template.id === templateId)
            : saved.find((template) => template.is_default);
          if (chosen) next = applyTemplate(next, chosen);
          const clientId = searchParams.get("client");
          if (clientId) next.client_id = clientId;
        }
      } else {
        found = await db.entities.Invoice.get(id);
        if (!found) throw new Error("This invoice was not found. It may have been deleted.");
        next = formFromRecord(found);
        await loadPayments(found.id);
      }
      setRecord(found);
      setForm(next);
      setBaseline(next);
    } catch (loadFailure) {
      console.error("Invoice load failed:", loadFailure);
      setLoadError(loadFailure.message || "The invoice could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  // ?action=send|cancel (from the Invoices list menu) is not part of what is loaded.
  const loadKey = (() => { const params = new URLSearchParams(searchParams); params.delete("action"); return params.toString(); })();
  useEffect(() => { load(); }, [id, loadKey]);

  // Bank details are admin-only; the preview and PDF leave them out if they cannot load.
  useEffect(() => {
    privateSettingsService.load().then((result) => setBank(result.bank)).catch(() => setBank(null));
  }, []);

  const isTemplate = Boolean(record?.is_template);
  const locked = isLocked(record);
  const status = record?.status || "draft";
  const proforma = form.invoice_type === "proforma";
  const client = clients.find((item) => item.id === form.client_id) || null;
  const currency = record?.id && !isTemplate ? recordCurrency(record) : (form.currency || currencyForClient(client));
  const isForeign = currency !== currencyCode();
  const totals = useMemo(() => (locked ? storedTotals(record) : invoiceTotals(form)), [locked, record, form]);
  const money = (value) => formatCurrency(value, currency);
  const paymentState = invoicePaymentState(record, payments);
  const takesPayments = canTakePayments(record) && !paymentsError;
  const paymentActions = usePaymentActions({ incomeEntries: payments, clientFor: () => client, onChanged: refreshAfterPayment });
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const clientProjects = projects.filter((project) => !form.client_id || project.client_id === form.client_id);
  const taxLabel = form.tax_type === "vat" || currency === "AED" ? "TRN" : "GSTIN";

  useLeaveGuard(dirty && !leaving.current, {
    allow: () => leaving.current,
    onLeave: () => setForm(baseline),
  });

  const set = (key, value) => { setError(""); setForm((current) => ({ ...current, [key]: value })); };
  const setPart = (index, key, value) => { setError(""); setForm((current) => ({ ...current, payment_schedule: current.payment_schedule.map((part, i) => (i === index ? { ...part, [key]: value } : part)) })); };
  const addPart = () => setForm((current) => ({ ...current, payment_schedule: [...current.payment_schedule, blankSchedulePart(current.payment_schedule[0]?.kind || "percent")] }));
  const removePart = (index) => setForm((current) => ({ ...current, payment_schedule: current.payment_schedule.filter((_, i) => i !== index) }));
  const splitSchedule = (percents) => setForm((current) => ({
    ...current,
    payment_schedule: percents.map((percent, index) => ({ ...blankSchedulePart("percent"), label: index === 0 ? "Advance" : index === percents.length - 1 ? "Final" : `Part ${index + 1}`, value: String(percent) })),
  }));
  const setItem = (index, key, value) => setForm((current) => ({ ...current, items: current.items.map((item, i) => (i === index ? { ...item, [key]: value } : item)) }));

  const chooseClient = (value) => {
    if (value === ADD_CLIENT) { setClientDialogOpen(true); return; }
    const clientId = value === NO_CLIENT ? "" : value;
    const next = clients.find((item) => item.id === clientId);
    setError("");
    setForm((current) => ({
      ...current,
      client_id: clientId,
      // A new invoice takes the client's details; the project must belong to the client.
      client_tax_id: next?.tax_id || "",
      project_id: projects.some((project) => project.id === current.project_id && project.client_id === clientId) ? current.project_id : "",
    }));
  };

  const chooseProject = (value) => {
    const projectId = value === NO_PROJECT ? "" : value;
    const project = projects.find((item) => item.id === projectId);
    setForm((current) => ({
      ...current,
      project_id: projectId,
      client_id: project?.client_id || current.client_id,
      client_tax_id: project?.client_id && project.client_id !== current.client_id ? clients.find((item) => item.id === project.client_id)?.tax_id || "" : current.client_tax_id,
    }));
  };

  const chooseTemplate = async (template) => {
    if (hasTypedItems(form.items) && !(await confirmAction({
      title: `Use “${template.name || template.template_name}”?`,
      description: "The items, due days, advance, tax settings, notes and terms already typed will be replaced. The client and dates stay.",
      confirmLabel: "Replace items",
      destructive: true,
    }))) return;
    setError("");
    setForm((current) => applyTemplate(current, template));
  };

  const addClient = async (clientData) => {
    const created = await db.entities.Client.create(clientData);
    const saved = created.data || created;
    setCreatedClients((current) => [...current.filter((item) => item.id !== saved.id), saved]);
    setForm((current) => ({ ...current, client_id: saved.id, client_tax_id: saved.tax_id || "", project_id: "" }));
  };

  // --- Checks ---------------------------------------------------------------

  const draftProblem = () => {
    if (form.items.some((item) => Number(item.quantity) < 0 || Number(item.rate) < 0)) return "Quantities and rates cannot be negative.";
    for (const [key, name] of [["discount_percent", "Discount"], ["tax_rate", "Tax rate"], ["advance_percent", "Advance"]]) {
      const value = form[key];
      if (value !== "" && value != null && (!(Number(value) >= 0) || Number(value) > 100)) return `${name} must be between 0 and 100%.`;
    }
    if (form.due_days !== "" && !(Number(form.due_days) >= 0)) return "Due days cannot be negative.";
    if (form.advance_paid !== "" && !(Number(form.advance_paid) >= 0)) return "The advance paid cannot be negative.";
    if (Number(form.advance_paid) > totals.total) return "The advance paid cannot be more than the total.";
    return "";
  };

  const sendProblem = () => {
    const draft = draftProblem();
    if (draft) return draft;
    if (form.source_advance > 0) return `The invoice this revises has ${money(form.source_advance)} advance deducted that is not recorded as a payment. Open it and use “Convert to payment” instead.`;
    if (!form.client_id) return "Choose a client before marking it as sent. A draft can be saved without one.";
    if (!form.issue_date) return "Enter the issue date.";
    if (!form.items.length || form.items.some((item) => !String(item.description).trim())) return "Give every item a description.";
    if (!(totals.total > 0)) return "The total must be more than 0. Enter your rates.";
    if (form.tax_enabled) {
      if (!form.tax_type) return "Choose the tax: CGST + SGST, IGST or VAT.";
      if (!(Number(form.tax_rate) > 0)) return "Enter the tax rate. It is never filled in for you.";
      if (form.tax_type !== "vat" && !settings.gstin) return "Add your GSTIN in Settings > Business details before sending a tax invoice.";
      if (form.tax_type === "vat" && !settings.uae_trn) return "Add your UAE TRN in Settings > Business details before sending a VAT invoice.";
      if (form.tax_type !== "vat" && !form.place_of_supply.trim()) return "Enter the place of supply (the client's state).";
    }
    if (isForeign && !(Number(form.rate) > 0)) return `This invoice is in ${currency}. Enter the exchange rate to ${currencyCode()} first.`;
    const schedule = scheduleProblem(buildData(), money);
    if (schedule) return schedule;
    return "";
  };

  // --- Saving ---------------------------------------------------------------

  const buildData = (overrides = {}) => {
    const next = { ...form, ...overrides };
    const t = invoiceTotals(next);
    const taxOn = Boolean(next.tax_enabled);
    return {
      invoice_type: next.invoice_type || "invoice",
      purpose: next.purpose || "",
      template_id: next.template_id || null,
      invoice_number: next.invoice_number || "",
      client_id: next.client_id || null,
      project_id: next.project_id || null,
      status: next.status || status,
      issue_date: next.issue_date || null,
      due_days: next.due_days === "" ? null : Number(next.due_days),
      due_date: dueDateFor(next.issue_date, next.due_days) || null,
      items: t.lines.map((line) => ({
        description: String(line.description || "").trim(),
        unit: String(line.unit || "").trim(),
        hsn_sac: taxOn ? String(line.hsn_sac || "").trim() : "",
        quantity: Number(line.quantity) || 0,
        rate: Number(line.rate) || 0,
        amount: line.amount,
        ...(Array.isArray(line.time_log_ids) && line.time_log_ids.length ? { time_log_ids: line.time_log_ids } : {}),
      })),
      discount_percent: percentOrNull(next.discount_percent),
      tax_enabled: taxOn,
      tax_type: taxOn ? next.tax_type || "" : "",
      tax_rate: taxOn ? percentOrNull(next.tax_rate) : null,
      place_of_supply: taxOn ? String(next.place_of_supply || "").trim() : "",
      client_tax_id: String(next.client_tax_id || "").replace(/\s+/g, "").toUpperCase(),
      subtotal: t.subtotal,
      discount_amount: t.discount,
      taxable_amount: t.taxable,
      taxes: t.taxes,
      tax_amount: t.tax,
      total_amount: t.total,
      advance_percent: percentOrNull(next.advance_percent),
      advance_paid: t.advance,
      balance_due: t.balance,
      notes: next.notes || "",
      terms: next.terms || "",
      ...(record?.id ? {} : { currency }),
      ...(isForeign || record?.exchange_rate || record?.base_amount ? exchangeFields({ currency, amount: t.total, rate: next.rate }) : {}),
      payment_schedule: scheduleFromForm(next.payment_schedule, { template: isTemplate, issueDate: next.issue_date }),
      ...(next.revises_invoice_id ? { revises_invoice_id: next.revises_invoice_id } : {}),
      ...(next.from_proforma_id ? { from_proforma_id: next.from_proforma_id } : {}),
      ...overrides,
    };
  };

  // Only what changed since the invoice was opened (or last saved) is saved, on top of the latest copy.
  const write = (data) => (record?.id ? db.entities.Invoice.update(record.id, data, { base: record }) : db.entities.Invoice.create(data));

  const afterSave = (saved) => {
    const next = formFromRecord(saved);
    setRecord(saved);
    setForm(next);
    setBaseline(next);
    if (!record?.id) {
      leaving.current = true;
      navigate(`/invoices/${saved.id}`, { replace: true });
      setTimeout(() => { leaving.current = false; }, 0);
    }
  };

  /**
   * Link the time the lines bill, and release time whose line was removed.
   * Returns the message to show when a line has time this invoice cannot bill,
   * or the link failed; "" when all is well.
   */
  const linkTime = async (saved, items) => {
    try {
      await syncInvoicedTime(saved, items || [], { db, revisesInvoiceId: saved.revises_invoice_id || form.revises_invoice_id || "" });
      return "";
    } catch (timeError) {
      console.error("Invoiced time could not be updated:", timeError);
      if (timeError instanceof TimeProblemError) return timeError.message;
      return `The time on this invoice could not be marked as invoiced: ${timeError?.message || "please try again"}. The invoice was saved as it is.`;
    }
  };

  /** Save the draft (or, once sent, only the parts that can still change). */
  const handleSave = async () => {
    if (saving || busy) return;
    const problem = locked ? "" : draftProblem();
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError("");
    try {
      let data;
      if (isTemplate) {
        if (!form.template_name.trim()) throw new Error("Enter a name for the template.");
        data = { ...templateFields(buildData()), template_name: form.template_name.trim(), is_template: true, status: "draft" };
      } else if (locked) {
        // The number, client, items and tax are locked; notes, terms and the rate are not.
        data = {
          notes: form.notes || "",
          terms: form.terms || "",
          ...(isForeign ? exchangeFields({ currency, amount: totals.total, rate: form.rate }) : {}),
        };
      } else {
        data = buildData({ status: "draft" });
      }
      const saved = await write(data);
      afterSave(saved);
      const timeProblem = !isTemplate && !locked ? await linkTime(saved, data.items) : "";
      if (timeProblem) setError(timeProblem);
      toast({ title: isTemplate ? "Template saved" : "Invoice saved", description: isTemplate ? saved.template_name : displayNumber(saved) });
    } catch (saveError) {
      console.error("Invoice save failed:", saveError);
      setError(saveError?.message || "The invoice could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const markAsSent = async () => {
    if (busy || saving) return;
    const problem = sendProblem();
    if (problem) { setError(problem); return; }
    // Time already billed elsewhere is never sent again: check the latest entries first.
    const billsTime = !proforma && timeIdsOnLines(form.items).length > 0;
    if (billsTime) {
      try {
        const problems = await timeProblems({ invoiceId: record?.id || "", revisesInvoiceId: form.revises_invoice_id, items: form.items, db });
        if (problems.length) { setError(timeProblemMessage(problems)); return; }
      } catch (checkError) {
        setError(`The time on this invoice could not be checked: ${checkError?.message || "please try again"}. It was not sent.`);
        return;
      }
    }
    // Time lines without a rate bill nothing: say so before the invoice is sent.
    const unpriced = timeLinesWithoutRate(form.items);
    if (unpriced.length && !(await confirmAction({
      title: unpriced.length === 1 ? "A time line has no rate" : `${unpriced.length} time lines have no rate`,
      description: "They add 0 to the invoice. Enter the hourly rate for each time line, or send it anyway.",
      confirmLabel: "Send anyway",
      cancelLabel: "Enter the rate",
    }))) return;
    const what = proforma ? "proforma invoice" : "invoice";
    if (!(await confirmAction({
      title: `Mark this ${what} as sent?`,
      description: `It gets its number now, and its client, items and tax are then locked. To change it later, create a revised copy or cancel it.${form.revises_invoice_id ? " The invoice it revises is cancelled." : ""}`,
      confirmLabel: "Mark as sent",
    }))) return;
    setBusy("send");
    setError("");
    const series = proforma ? "proforma" : "invoice";
    const prefix = proforma ? settings.proforma_prefix : settings.invoice_prefix;
    const getNumber = () => nextInvoiceNumber({ series, prefix, issueDate: form.issue_date });
    // Saves to this invoice; after the first save (a new one) it is that record.
    let current = record;
    const save = async (data) => {
      const saved = current?.id ? await db.entities.Invoice.update(current.id, data, { base: current }) : await db.entities.Invoice.create(data);
      current = saved;
      return saved;
    };
    try {
      if (billsTime) {
        // Link the time while it is still a draft: if that fails, or another
        // invoice took the time meanwhile, it is not sent.
        const draftData = buildData({ status: "draft" });
        const draft = await save(draftData);
        const timeProblem = await linkTime(draft, draftData.items);
        if (timeProblem) {
          afterSave(draft);
          setError(timeProblem);
          return;
        }
      }
      // Older invoices keep the number they already have.
      const keptNumber = record?.invoice_number || "";
      let data = buildData({
        status: "sent",
        sent_date: todayISO(),
        invoice_number: keptNumber || await getNumber(),
        client_snapshot: {
          name: client?.company_name || client?.name || "",
          contact: client?.contact_person || "",
          email: client?.email || "",
          address: client?.billing_address || "",
          tax_id: String(form.client_tax_id || "").replace(/\s+/g, "").toUpperCase(),
        },
      });
      let saved;
      try {
        saved = await save(data);
      } catch (saveError) {
        // Someone took the number at the same moment: take the next one, once.
        if (keptNumber || !isNumberTaken(saveError)) throw saveError;
        data = { ...data, invoice_number: await getNumber() };
        saved = await save(data);
      }
      if (form.revises_invoice_id) {
        try {
          await db.entities.Invoice.update(form.revises_invoice_id, {
            status: "cancelled", cancel_reason: `Replaced by ${saved.invoice_number}`, cancelled_at: nowISO(), replaced_by_invoice_id: saved.id,
          });
        } catch (cancelError) {
          console.error("Revised invoice: cancelling the original failed:", cancelError);
          toast({ title: "Cancel the original yourself", description: `${saved.invoice_number} was sent, but the invoice it revises could not be cancelled. Open it and cancel it.`, variant: "destructive" });
        }
      }
      afterSave(saved);
      // A revision: the original's time has just moved here; release any whose line was removed.
      if (billsTime && form.revises_invoice_id) {
        const timeProblem = await linkTime(saved, data.items);
        if (timeProblem) toast({ title: "Check the time on this invoice", description: timeProblem, variant: "destructive" });
      }
      toast({ title: "Marked as sent", description: `${saved.invoice_number}, sent on ${formatDate(saved.sent_date)}.` });
    } catch (sendError) {
      console.error("Mark as sent failed:", sendError);
      if (sendError instanceof NumberingNotReadyError && dirty) {
        // Keep the work: save it as a draft, then explain.
        try { afterSave(await save(buildData({ status: "draft" }))); } catch { /* the message below still applies */ }
      }
      if (current && current !== record) afterSave(current);
      setError(sendError?.message || "The invoice could not be marked as sent. Please try again.");
    } finally {
      setBusy("");
    }
  };

  // "Mark as paid" records a final payment for what is left; it never just changes the status.
  const markPaid = () => {
    if (busy) return;
    if (paymentsError) { setError(paymentsError); return; }
    paymentActions.record(record, { final: true });
  };

  const cancelInvoice = async () => {
    const reason = await askText({
      title: `Cancel ${displayNumber(record)}?`,
      description: "It stays in the list with its number, but is no longer counted. This cannot be undone.",
      label: "Reason for cancelling",
      multiline: true,
      confirmLabel: "Cancel invoice",
      destructive: true,
    });
    if (!reason) return;
    setBusy("cancel");
    try {
      const saved = await db.entities.Invoice.update(record.id, { status: "cancelled", cancel_reason: reason, cancelled_at: nowISO() });
      afterSave(saved);
      toast({ title: "Invoice cancelled", description: displayNumber(saved) });
    } catch (cancelError) {
      setError(cancelError?.message || "The invoice could not be cancelled.");
    } finally {
      setBusy("");
    }
  };

  const deleteDraft = async () => {
    const confirmation = isTemplate
      ? { title: `Delete the template “${record.template_name || "Untitled"}”?`, description: "It is removed for good.", confirmLabel: "Delete template", destructive: true }
      : deleteDraftConfirmation(record, client?.company_name || client?.name || "");
    if (!(await confirmAction(confirmation))) return;
    setBusy("delete");
    try {
      // Checked again against the saved record: only drafts (and templates) are deleted.
      await deleteDraftInvoice(record.id, { allowTemplate: isTemplate });
      leaving.current = true;
      navigate("/invoices", { replace: true });
    } catch (deleteError) {
      setError(deleteError?.message || "It could not be deleted.");
      setBusy("");
    }
  };

  const saveAsTemplate = async () => {
    const name = await askText({
      title: "Save as template",
      description: "The items, units, rates, due days, advance, tax settings, notes and terms are saved. The client, number, dates and status are not.",
      label: "Template name",
      initial: form.purpose || "",
      confirmLabel: "Save template",
    });
    if (!name) return;
    setBusy("template");
    try {
      const created = await db.entities.Invoice.create({ ...templateFields(buildData()), template_name: name, is_template: true, status: "draft" });
      setTemplates((current) => [...current, created]);
      toast({ title: "Template saved", description: `“${name}” can be chosen for new invoices.` });
    } catch (templateError) {
      setError(templateError?.message || "The template could not be saved.");
    } finally {
      setBusy("");
    }
  };

  const setAsDefault = async () => {
    setBusy("default");
    try {
      const others = templates.filter((template) => template.is_default && template.id !== record.id);
      await Promise.all(others.map((template) => db.entities.Invoice.update(template.id, { is_default: false })));
      const saved = await db.entities.Invoice.update(record.id, { is_default: !record.is_default });
      setRecord(saved);
      toast({ title: saved.is_default ? "Default template set" : "No default template", description: saved.is_default ? "New invoices start from it." : "New invoices start blank." });
    } catch (defaultError) {
      setError(defaultError?.message || "The default could not be changed.");
    } finally {
      setBusy("");
    }
  };

  const downloadPdf = async () => {
    setBusy("pdf");
    try {
      const [{ buildInvoicePdf }, { loadLogo }] = await Promise.all([import("@/lib/invoicePdf"), import("@/lib/pdfAssets")]);
      const agency = agencyDetails();
      const logo = await loadLogo(agency.logoUrl);
      if (agency.logoUrl && !logo) toast({ title: "Logo left out", description: "The logo could not be loaded, so the PDF was made without it." });
      const data = locked ? record : { ...buildData(), currency, status };
      buildInvoicePdf(data, client, agency, { logo, bank, totals, payments: { received: paymentState.received, tds: paymentState.tds } }).save(`${(data.invoice_number || "draft-invoice").replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`);
    } catch (pdfError) {
      console.error("Invoice PDF failed:", pdfError);
      if (noticeStaleBuild(pdfError)) return;
      toast({ title: "Could not make the PDF", description: pdfError?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy("");
    }
  };

  // --- Page -------------------------------------------------------------------

  // The Invoices list's "Mark as sent" and "Cancel invoice" open this page and run
  // the same actions here, once the invoice has loaded.
  const requested = searchParams.get("action");
  useEffect(() => {
    if (loading || !record?.id || !requested) return;
    setSearchParams((params) => { const next = new URLSearchParams(params); next.delete("action"); return next; }, { replace: true });
    if (requested === "send" && !locked && !isTemplate) markAsSent();
    if (requested === "cancel" && canReviseOrCancel(record, payments)) cancelInvoice();
  }, [loading, record?.id, requested]);

  if (loading) return <ListSkeleton rows={6} label="Loading invoice" />;
  if (loadError) {
    return (
      <div>
        <Link to="/invoices" className="mb-4 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> All invoices</Link>
        <p role="alert" className="mb-3 text-sm text-destructive">{loadError}</p>
        <LoadErrorPanel what="this invoice" onRetry={load} retrying={loading} />
      </div>
    );
  }

  const previewData = locked ? record : { ...buildData(), currency, status: isTemplate ? "draft" : status };
  const model = invoiceDocument(previewData, totals, { client, agency: agencyDetails(settings), bank, payments: { received: paymentState.received, tds: paymentState.tds } });
  const title = isTemplate ? `Template: ${record.template_name || "Untitled"}` : isNew ? (form.revises_invoice_id ? "Revised invoice" : proforma ? "New proforma invoice" : "New invoice") : displayNumber(record);
  // An invoice with payments is not revised or cancelled until they are moved or deleted.
  // An advance that is not a payment is converted, never carried into a revised copy.
  const advance = record?.id ? unrecordedAdvance(record) : 0;
  const canRevise = canReviseOrCancel(record, payments);
  const whyNoConvert = advance ? (paymentsError || convertProblem(record, payments)) : "";
  const shownStatus = locked && !proforma && status !== "cancelled" ? paymentState.status : status;

  return (
    <div className="pb-24">
      <Link to="/invoices" className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> All invoices</Link>
      <PageHeader
        title={title}
        description={isTemplate ? "Templates keep items, rates, due days, advance, tax settings, notes and terms." : `${INVOICE_TYPES.find((type) => type.value === form.invoice_type)?.label || "Invoice"}${record?.sent_date ? ` · sent ${formatDate(record.sent_date)}` : ""}`}
        action={!isTemplate && !isNew && <StatusBadge status={shownStatus} label={shownStatus === "part_paid" ? "Part paid" : undefined} />}
      />

      <div className="mb-4 flex flex-wrap gap-2">
        {!isTemplate && !locked && <Button onClick={markAsSent} disabled={Boolean(busy) || saving}><Send className="mr-2 h-4 w-4" aria-hidden="true" />{busy === "send" ? "Sending…" : "Mark as sent"}</Button>}
        {takesPayments && paymentState.balance > 0 && <Button onClick={markPaid} disabled={Boolean(busy)}><CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />Mark as paid</Button>}
        {locked && proforma && status !== "cancelled" && <Button asChild variant="outline"><Link to={`/invoices/new?copy=${encodeURIComponent(record.id)}&mode=invoice`}><FilePlus2 className="mr-2 h-4 w-4" aria-hidden="true" />Create invoice from this proforma</Link></Button>}
        {!isTemplate && <Button variant="outline" onClick={downloadPdf} disabled={Boolean(busy)}><FileDown className="mr-2 h-4 w-4" aria-hidden="true" />{busy === "pdf" ? "Making PDF…" : "Download PDF"}</Button>}
        {!isTemplate && <Button variant="outline" onClick={saveAsTemplate} disabled={Boolean(busy)}><Copy className="mr-2 h-4 w-4" aria-hidden="true" />Save as template</Button>}
        {canRevise && <Button asChild variant="outline"><Link to={`/invoices/new?copy=${encodeURIComponent(record.id)}&mode=revise`}><Pencil className="mr-2 h-4 w-4" aria-hidden="true" />Create revised copy</Link></Button>}
        {canRevise && <Button variant="outline" className="text-destructive" onClick={cancelInvoice} disabled={Boolean(busy)}><Ban className="mr-2 h-4 w-4" aria-hidden="true" />Cancel invoice</Button>}
        {isTemplate && <Button variant="outline" onClick={setAsDefault} disabled={Boolean(busy)}><Star className="mr-2 h-4 w-4" aria-hidden="true" />{record.is_default ? "Remove as default" : "Set as default"}</Button>}
        {record?.id && (isTemplate || status === "draft") && <Button variant="outline" className="text-destructive" onClick={deleteDraft} disabled={Boolean(busy)}><Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />{isTemplate ? "Delete template" : "Delete draft"}</Button>}
        <Button variant="outline" className="lg:hidden" onClick={() => setShowPreview((on) => !on)} aria-pressed={showPreview}><Eye className="mr-2 h-4 w-4" aria-hidden="true" />{showPreview ? "Show form" : "Preview"}</Button>
      </div>

      {error && <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{error}</p>}
      {locked && (
        <p className="mb-4 flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {status === "cancelled"
            ? `Cancelled${record.cancelled_at ? ` on ${formatDate(record.cancelled_at)}` : ""}: ${record.cancel_reason || "no reason given"}.`
            : "This invoice has been sent, so its number, client, items and tax are locked. To change them, create a revised copy or cancel it. Notes, terms and the exchange rate can still change."}
        </p>
      )}
      {advance > 0 && (
        <div role="status" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="font-medium">{money(advance)} advance is not recorded as a payment</p>
          <p className="mt-1">It was deducted on this invoice before payments existed, so it is not in income and has no receipt.</p>
          {status === "draft" ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p>Stop deducting it here, and record it as a payment once the invoice is sent.</p>
              <Button type="button" size="sm" variant="outline" onClick={() => set("advance_paid", "")} disabled={form.advance_paid === ""}>{form.advance_paid === "" ? "Removed: save the draft" : "Stop deducting it"}</Button>
            </div>
          ) : whyNoConvert ? (
            <p className="mt-2">{whyNoConvert}</p>
          ) : (
            <Button type="button" size="sm" className="mt-2" onClick={() => setConverting(true)} disabled={Boolean(busy)}><ArrowRightLeft className="mr-2 h-4 w-4" aria-hidden="true" />Convert to payment</Button>
          )}
        </div>
      )}
      {form.source_advance > 0 && !record?.id && <p role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">The invoice this revises has {money(form.source_advance)} advance deducted that is not recorded as a payment. This copy does not deduct it, and it cannot be sent until the advance is converted: open the original and use “Convert to payment”.</p>}
      {form.revises_invoice_id && !record?.id && <p className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">This revises another invoice. When you mark it as sent, the original is cancelled with the reason “Replaced by” this invoice's number.</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className={`min-w-0 space-y-4 ${showPreview ? "max-lg:hidden" : ""}`}>
          {isTemplate && (
            <Section title="Template" id="invoice-template">
              <div className="grid gap-1.5">
                <Label htmlFor="invoice-template-name">Template name</Label>
                <Input id="invoice-template-name" value={form.template_name} onChange={(event) => set("template_name", event.target.value)} />
              </div>
            </Section>
          )}

          <Section title="Purpose" id="invoice-purpose">
            <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
              <div className="grid gap-1.5 sm:max-w-xs">
                <Label htmlFor="invoice-type">Type</Label>
                <Select value={form.invoice_type} onValueChange={(value) => set("invoice_type", value)} disabled={locked}>
                  <SelectTrigger id="invoice-type" aria-label="Type"><SelectValue /></SelectTrigger>
                  <SelectContent>{INVOICE_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
                </Select>
                {proforma && <p className="text-xs text-muted-foreground">A proforma has its own number series and never counts as income. Once paid, create the invoice from it.</p>}
              </div>
              {!locked && (
                <div role="group" aria-label="Choose a purpose">
                  <p className="mb-2 text-sm font-medium">Choose a purpose</p>
                  <div className="flex flex-wrap gap-2">
                    {[...STARTER_TEMPLATES, ...templates].map((template) => {
                      const name = template.name || template.template_name || "Untitled template";
                      const current = (template.starter ? form.purpose === template.purpose && !form.template_id : form.template_id === template.id) && hasTypedItems(form.items);
                      return (
                        <Button key={template.id} type="button" size="sm" variant={current ? "default" : "outline"} onClick={() => chooseTemplate(template)} aria-pressed={current}>
                          {name}{template.is_default ? " (default)" : ""}
                        </Button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">Starting points have rates of 0, so you enter your own prices.</p>
                </div>
              )}
            </fieldset>
          </Section>

          {!isTemplate && (
            <Section title="Client" id="invoice-client">
              <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
                <div className="grid gap-1.5">
                  <Label htmlFor="invoice-client">Client</Label>
                  <Select value={form.client_id || NO_CLIENT} onValueChange={chooseClient} disabled={locked}>
                    <SelectTrigger id="invoice-client" aria-label="Client"><SelectValue placeholder="Choose a client" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_CLIENT}>No client yet</SelectItem>
                      {clients.map((item) => <SelectItem key={item.id} value={item.id}>{item.company_name || item.name}</SelectItem>)}
                      <SelectItem value={ADD_CLIENT}>+ Add a client</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Needed to mark it as sent; a draft can be saved without one.{client && !client.billing_address ? " This client has no billing address yet: add it on the client." : ""}</p>
                </div>
              </fieldset>
            </Section>
          )}

          {!isTemplate && (
            <Section title="Project" id="invoice-project">
              <fieldset disabled={locked} className="min-w-0 border-0 p-0">
                <Label htmlFor="invoice-project" className="sr-only">Project</Label>
                <Select value={form.project_id || NO_PROJECT} onValueChange={chooseProject} disabled={locked}>
                  <SelectTrigger id="invoice-project" aria-label="Project"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_PROJECT}>No project</SelectItem>
                    {clientProjects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </fieldset>
            </Section>
          )}

          <Section title="Items" id="invoice-items">
            <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
              {form.items.map((item, index) => {
                const line = totals.lines[index];
                const n = index + 1;
                return (
                  <div key={index} className="grid gap-2 rounded-lg border p-3" role="group" aria-label={`Item ${n}`}>
                    {(item.time_log_ids || []).length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        Bills {item.time_log_ids.length} time {item.time_log_ids.length === 1 ? "entry" : "entries"}{!(Number(item.rate) > 0) && <span className="font-medium text-amber-800 dark:text-amber-300"> · No rate yet</span>}
                      </p>
                    )}
                    <div className="grid gap-1.5">
                      <Label htmlFor={`item-${index}-description`}>Description</Label>
                      <Textarea id={`item-${index}-description`} rows={2} value={item.description} onChange={(event) => setItem(index, "description", event.target.value)} />
                    </div>
                    <div className={`grid gap-2 ${form.tax_enabled ? "grid-cols-2 sm:grid-cols-5" : "grid-cols-2 sm:grid-cols-4"}`}>
                      <div className="grid gap-1.5"><Label htmlFor={`item-${index}-qty`}>Quantity</Label><Input id={`item-${index}-qty`} type="number" min="0" step="any" inputMode="decimal" value={item.quantity} onChange={(event) => setItem(index, "quantity", event.target.value)} /></div>
                      <div className="grid gap-1.5"><Label htmlFor={`item-${index}-unit`}>Unit</Label><Input id={`item-${index}-unit`} placeholder="month, post…" value={item.unit} onChange={(event) => setItem(index, "unit", event.target.value)} /></div>
                      <div className="grid gap-1.5"><Label htmlFor={`item-${index}-rate`}>Rate</Label><Input id={`item-${index}-rate`} type="number" min="0" step="any" inputMode="decimal" value={item.rate} onChange={(event) => setItem(index, "rate", event.target.value)} /></div>
                      {form.tax_enabled && <div className="grid gap-1.5"><Label htmlFor={`item-${index}-hsn`}>HSN/SAC</Label><Input id={`item-${index}-hsn`} value={item.hsn_sac} onChange={(event) => setItem(index, "hsn_sac", event.target.value)} /></div>}
                      <div className="grid gap-1.5"><span className="text-sm font-medium">Amount</span><p className="flex min-h-10 items-center text-sm font-semibold" aria-label={`Amount for item ${n}`}>{money(line?.amount || 0)}</p></div>
                    </div>
                    {!locked && (form.items.length > 1 || (item.time_log_ids || []).length > 0) && (
                      <Button type="button" variant="ghost" size="sm" className="justify-self-start text-destructive" onClick={() => { const rest = form.items.filter((_, i) => i !== index); set("items", rest.length ? rest : [makeInvoiceItem()]); }} aria-label={`Remove item ${n}`}>
                        <Trash2 className="mr-1 h-4 w-4" aria-hidden="true" /> Remove
                      </Button>
                    )}
                  </div>
                );
              })}
              {!locked && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => set("items", [...form.items, makeInvoiceItem()])}><Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Add item</Button>
                  <ServicePicker currency={currency} onPick={(item) => set("items", addOrFill(form.items, { ...item, quantity: String(item.quantity), rate: String(item.rate) }, makeInvoiceItem()))} />
                </div>
              )}
              {!locked && !isTemplate && !proforma && client && (
                <UnbilledTimePanel
                  client={client}
                  currency={currency}
                  workspaceCurrency={currencyCode()}
                  items={form.items}
                  projectMap={lookups.projectMap}
                  onAdd={(lines) => set("items", [...form.items.filter((item) => item.description.trim() || Number(item.rate) || (item.time_log_ids || []).length), ...lines])}
                />
              )}
            </fieldset>
          </Section>

          <Section title="Tax and discount" id="invoice-tax">
            <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
              <div className="grid gap-1.5 sm:max-w-xs">
                <Label htmlFor="invoice-discount">Discount (%)</Label>
                <Input id="invoice-discount" type="number" min="0" max="100" step="any" value={form.discount_percent} onChange={(event) => set("discount_percent", event.target.value)} />
              </div>
              <div className="flex items-center gap-3">
                <Switch id="invoice-tax-on" checked={form.tax_enabled} onCheckedChange={(on) => set("tax_enabled", on)} disabled={locked} />
                <Label htmlFor="invoice-tax-on">Charge tax</Label>
              </div>
              {form.tax_enabled && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="invoice-tax-type">Tax</Label>
                    <Select value={form.tax_type || undefined} onValueChange={(value) => set("tax_type", value)} disabled={locked}>
                      <SelectTrigger id="invoice-tax-type" aria-label="Tax"><SelectValue placeholder="Choose" /></SelectTrigger>
                      <SelectContent>{TAX_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="invoice-tax-rate">Tax rate (%)</Label>
                    <Input id="invoice-tax-rate" type="number" min="0" max="100" step="any" value={form.tax_rate} onChange={(event) => set("tax_rate", event.target.value)} aria-describedby="invoice-tax-rate-help" />
                    <p id="invoice-tax-rate-help" className="text-xs text-muted-foreground">{form.tax_type === "cgst_sgst" ? "The total rate; it is split equally into CGST and SGST." : "Type the rate yourself."}</p>
                  </div>
                  {form.tax_type !== "vat" && (
                    <div className="grid gap-1.5">
                      <Label htmlFor="invoice-place">Place of supply</Label>
                      <Input id="invoice-place" placeholder="State, such as Kerala (32)" value={form.place_of_supply} onChange={(event) => set("place_of_supply", event.target.value)} />
                    </div>
                  )}
                  <div className="grid gap-1.5">
                    <Label htmlFor="invoice-client-tax">Client {taxLabel}</Label>
                    <Input id="invoice-client-tax" value={form.client_tax_id} onChange={(event) => set("client_tax_id", event.target.value)} />
                  </div>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    Your {form.tax_type === "vat" ? `TRN: ${settings.uae_trn || "not set"}` : `GSTIN: ${settings.gstin || "not set"}`}, from Settings &gt; Business details. The title becomes “TAX INVOICE”.
                  </p>
                </div>
              )}
            </fieldset>
          </Section>

          <Section title="Payment" id="invoice-payment">
            <div className="grid gap-3 sm:grid-cols-2">
              {!isTemplate && (
                <div className="grid gap-1.5">
                  <Label htmlFor="invoice-issue-date">Issue date</Label>
                  <Input id="invoice-issue-date" type="date" value={form.issue_date} onChange={(event) => set("issue_date", event.target.value)} disabled={locked} />
                </div>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="invoice-due-days">Due in (days)</Label>
                <Input id="invoice-due-days" type="number" min="0" step="1" value={form.due_days} onChange={(event) => set("due_days", event.target.value)} disabled={locked} aria-describedby="invoice-due-date" />
                {!isTemplate && <p id="invoice-due-date" className="text-xs text-muted-foreground">{dueDateFor(form.issue_date, form.due_days) ? `Due ${formatDate(locked ? record.due_date : dueDateFor(form.issue_date, form.due_days))}` : "No due date"}</p>}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="invoice-advance-percent">Advance requested (%)</Label>
                <Input id="invoice-advance-percent" type="number" min="0" max="100" step="any" value={form.advance_percent} onChange={(event) => set("advance_percent", event.target.value)} disabled={locked} />
              </div>
            </div>

            <fieldset className="mt-4 rounded-lg border p-3" disabled={locked}>
              <legend className="px-1 text-sm font-medium">Payment schedule (optional)</legend>
              {form.payment_schedule.length === 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-muted-foreground">Split the total into parts with due dates.</p>
                  <Button type="button" size="sm" variant="outline" onClick={() => splitSchedule([50, 30, 20])}>50 / 30 / 20</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => splitSchedule([50, 50])}>50 / 50</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={addPart}><Plus className="mr-1 h-4 w-4" aria-hidden="true" />Add part</Button>
                </div>
              ) : (
                <div className="space-y-2">
                  {form.payment_schedule.map((part, index) => (
                    <div key={index} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_6rem_6.5rem_9rem_auto]" role="group" aria-label={`Schedule part ${index + 1}`}>
                      <Input aria-label="Part name" value={part.label} placeholder={`Part ${index + 1}`} onChange={(event) => setPart(index, "label", event.target.value)} />
                      <Input aria-label={part.kind === "percent" ? "Percentage" : "Amount"} type="number" min="0" step="any" value={part.value} onChange={(event) => setPart(index, "value", event.target.value)} />
                      <Select value={part.kind} onValueChange={(value) => setPart(index, "kind", value)}>
                        <SelectTrigger aria-label="Percentage or amount"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="percent">%</SelectItem><SelectItem value="amount">{currency}</SelectItem></SelectContent>
                      </Select>
                      {isTemplate
                        ? <Input aria-label="Due days after issue" type="number" min="0" step="1" placeholder="Days after issue" value={part.due_days} onChange={(event) => setPart(index, "due_days", event.target.value)} />
                        : <Input aria-label="Due date" type="date" value={part.due_date} onChange={(event) => setPart(index, "due_date", event.target.value)} />}
                      <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => removePart(index)} aria-label={`Remove schedule part ${index + 1}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={addPart}><Plus className="mr-1 h-4 w-4" aria-hidden="true" />Add part</Button>
                    {!isTemplate && (() => {
                      const problem = scheduleProblem(buildData(), money);
                      return <p className={`text-xs ${problem ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{problem || "The parts add up to the total."}</p>;
                    })()}
                  </div>
                </div>
              )}
            </fieldset>
            {!isTemplate && isForeign && (
              <div className="mt-3">
                <ExchangeRateFields currency={currency} amount={totals.total} value={{ rate: form.rate, base: form.base }} onChange={({ rate, base }) => setForm((current) => ({ ...current, rate, base }))} required={RATE_STATUSES.includes(status)} />
              </div>
            )}
            <dl className="mt-4 grid gap-1 text-sm">
              <div className="flex justify-between"><dt>Total</dt><dd className="font-semibold">{money(totals.total)}</dd></div>
              {totals.advance > 0 && <div className="flex justify-between"><dt>Balance due</dt><dd className="font-semibold">{money(totals.balance)}</dd></div>}
            </dl>
            {locked && !proforma && status !== "cancelled" && (
              <div className="mt-4 border-t pt-4">
                <h3 className="mb-2 text-sm font-semibold">Payments</h3>
                {paymentsError && <p role="alert" className="mb-2 text-sm text-destructive">{paymentsError} <button type="button" className="underline" onClick={() => loadPayments()}>Try again</button></p>}
                <InvoicePayments
                  state={paymentState}
                  currency={currency}
                  canRecord={takesPayments}
                  busy={paymentActions.busy || busy}
                  onRecord={() => paymentActions.record(record)}
                  onEdit={(payment) => paymentActions.edit(record, payment)}
                  onDelete={(payment) => paymentActions.remove(record, payment)}
                  onReceipt={(payment) => paymentActions.receipt(record, payment)}
                />
                {payments.length > 0 && ["sent", "viewed", "overdue"].includes(status) && <p className="mt-2 text-xs text-muted-foreground">An invoice with payments cannot be revised or cancelled. Delete its payments first.</p>}
              </div>
            )}
          </Section>

          <Section title="Notes" id="invoice-notes">
            <div className="grid gap-3">
              <div className="grid gap-1.5"><Label htmlFor="invoice-notes-text">Notes</Label><Textarea id="invoice-notes-text" rows={3} value={form.notes} onChange={(event) => set("notes", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label htmlFor="invoice-terms">Terms</Label><Textarea id="invoice-terms" rows={3} value={form.terms} onChange={(event) => set("terms", event.target.value)} /></div>
            </div>
          </Section>
        </div>

        <div className={`min-w-0 ${showPreview ? "" : "max-lg:hidden"}`}>
          <div className="lg:sticky lg:top-4">
            <InvoicePreview model={model} logoUrl={settings.logo_url || ""} />
          </div>
        </div>
      </div>

      {/* Errors show once, at the top of the page. */}
      <UnsavedChangesBar dirty={dirty} saving={saving} onSave={handleSave} onDiscard={() => { setError(""); setForm(baseline); }} />
      <AskTextDialog ask={ask} onClose={() => setAsk(null)} />
      {paymentActions.dialog}
      {advance > 0 && (
        <ConvertAdvanceDialog
          open={converting}
          onOpenChange={setConverting}
          invoice={record}
          payments={payments}
          invoicePrefix={settings.invoice_prefix}
          receiptPrefix={settings.receipt_prefix}
          onConverted={({ revised }) => {
            toast({ title: "Advance recorded as a payment", description: `${revised.invoice_number} replaces ${displayNumber(record)}.` });
            leaving.current = true;
            navigate(`/invoices/${revised.id}`);
            setTimeout(() => { leaving.current = false; }, 0);
          }}
        />
      )}
      <ClientDialog open={clientDialogOpen} onOpenChange={setClientDialogOpen} client={null} users={lookups.users || []} onSave={addClient} />
    </div>
  );
}
