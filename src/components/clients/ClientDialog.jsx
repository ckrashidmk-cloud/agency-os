import React, { useMemo, useState, useEffect } from "react";
import { currencyCode, currencyLabel } from "@/lib/format";
import { NO_AUTOFILL, confirmInvitation } from "@/lib/invitationConfirm";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Plus, X } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import LogoUploader from "@/components/branding/LogoUploader";
import { PLATFORMS } from "@/components/content/platforms";
import { customerPortalService } from "@/lib/customerPortalService";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { INTAKE_MODES, intakeMode, planUsage, portalLabel, suggestStraightToTask } from "@/lib/clientRequests";

const INTAKE_FIELDS = ["intake_mode", "intake_staff_id", "intake_project_id", "intake_days", "intake_monthly_jobs"];
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { useSharedList } from "@/lib/sharedLists";
import { customerAccountEmails, splitInvitationHistory } from "@/lib/invitationHistory";

const STATUSES = ["lead", "active", "inactive", "churned"];
const CURRENCIES = ["INR", "USD", "EUR", "GBP", "CAD", "AUD", "AED", "SGD"];

const DEFAULT_INDUSTRIES = [
  "Agency", "E-commerce", "SaaS", "Retail", "Healthcare",
  "Finance", "Education", "Real Estate", "Technology",
  "Manufacturing", "Food & Beverage", "Travel & Tourism",
  "Media & Entertainment", "Legal", "Non-Profit",
];

const BUDGET_TYPES = [
  { value: "none", label: "None" },
  { value: "monthly", label: "Monthly Retainer" },
  { value: "project", label: "Project Based" },
  { value: "hourly", label: "Hourly Rate" },
];


const EMPTY_FORM = {
  company_name: "",
  contact_person: "",
  email: "",
  phone: "",
  whatsapp_number: "",
  industry: "",
  status: "active",
  website: "",
  budget_type: "none",
  budget_amount: "",
  currency: "__default__",
  billing_address: "",
  tax_id: "",
  notes: "",
  logo_url: "",
  monthly_content_target: 0,
  supported_platforms: [],
  account_manager_id: "",
  is_own_company: false,
  // "When this client sends work" (admins only). Empty mode means Ask me first.
  intake_mode: "ask",
  intake_staff_id: "",
  intake_project_id: "",
  intake_days: "",
  intake_monthly_jobs: "",
};

const INVITE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The invitation boxes belong to no form, so the browser never checks them on Save, and Enter does nothing. */
const OUTSIDE_SAVE = { form: "client-portal-invitation", onKeyDown: (event) => { if (event.key === "Enter") event.preventDefault(); } };

export default function ClientDialog({ open, onOpenChange, client, users = [], onSave, showCustomerInvitations = false, ownCompany = null, portalStatus = "" }) {
  const { toast } = useToast();
  const { user } = useAuth();
  // Budgets and currency are admin-only (the database refuses staff changes).
  const isAdmin = user?.role === "admin";
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  // Shared by the whole workspace; only admins add to them.
  const industriesList = useSharedList("industries");
  const budgetTypesList = useSharedList("budget_types");
  const customIndustries = industriesList.items;
  const customBudgetTypes = budgetTypesList.items;
  const [addingIndustry, setAddingIndustry] = useState(false);
  const [newIndustry, setNewIndustry] = useState("");
  const [addingBudgetType, setAddingBudgetType] = useState(false);
  const [newBudgetType, setNewBudgetType] = useState("");
  const [portalClient, setPortalClient] = useState(client);
  const [invitationEmail, setInvitationEmail] = useState("");
  const [invitationError, setInvitationError] = useState("");
  const [invitationName, setInvitationName] = useState("");
  const [invitations, setInvitations] = useState([]);
  // Revoked ones, and expired or failed ones replaced by a newer invitation or an account, are history.
  const [showInvitationHistory, setShowInvitationHistory] = useState(false);
  const invitationLists = useMemo(() => {
    const accounts = customerAccountEmails(invitations);
    return splitInvitationHistory(invitations, (email) => accounts.has(email));
  }, [invitations]);
  const shownInvitations = showInvitationHistory ? [...invitationLists.current, ...invitationLists.history] : invitationLists.current;
  const [loadingInvitations, setLoadingInvitations] = useState(false);
  const [sendingInvitation, setSendingInvitation] = useState(false);
  const [profileChangeRequests, setProfileChangeRequests] = useState([]);
  const [loadingProfileChanges, setLoadingProfileChanges] = useState(false);
  const [reviewingRequestId, setReviewingRequestId] = useState("");

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));


  // A new client gets its id now, so its logo can be stored under it before the first save.
  const [draftId, setDraftId] = useState(() => client?.id || crypto.randomUUID());
  // The portal details follow the latest copy of the client; the form does not.
  // Only when its details change, so a new copy of the same client does not re-render forever.
  const clientJson = JSON.stringify(client ?? null);
  useEffect(() => { if (open) setPortalClient(JSON.parse(clientJson)); }, [clientJson, open]);
  // Filled when it opens or another client is chosen, never while typing.
  useFillOnOpen(open, client?.id || "", () => {
    setDraftId(client?.id || crypto.randomUUID());
    if (client) {
      setForm({
        company_name: client.company_name || client.name || "",
        contact_person: client.contact_person || "",
        email: client.email || "",
        phone: client.phone || "",
        whatsapp_number: client.whatsapp_number || "",
        industry: client.industry || "",
        status: client.status || "active",
        website: client.website || "",
        budget_type: client.budget_type || "none",
        budget_amount: client.budget_amount ?? "",
        currency: client.currency || "__default__",
        billing_address: client.billing_address || "",
        tax_id: client.tax_id || "",
        notes: client.notes || "",
        logo_url: client.logo_url || "",
        monthly_content_target: client.monthly_content_target ?? 0,
        supported_platforms: client.supported_platforms || [],
        account_manager_id: client.account_manager_id || "",
        is_own_company: client.is_own_company === true,
        intake_mode: intakeMode(client),
        intake_staff_id: client.intake_staff_id || "",
        intake_project_id: client.intake_project_id || "",
        intake_days: client.intake_days ?? "",
        intake_monthly_jobs: client.intake_monthly_jobs ?? "",
      });
    } else {
      setForm(EMPTY_FORM);
    }
    setAddingIndustry(false);
    setNewIndustry("");
    setAddingBudgetType(false);
    setNewBudgetType("");
  });

  useEffect(() => {
    if (!showCustomerInvitations || !open || !portalClient?.id) {
      setInvitations([]);
      return;
    }
    let active = true;
    setInvitationEmail(portalClient.email || "");
    setInvitationName(portalClient.contact_person || "");
    setLoadingInvitations(true);
    customerPortalService.listInvitations(portalClient.id)
      .then((items) => { if (active) setInvitations(items); })
      .catch((error) => {
        if (active) toast({ title: "Could not load customer accounts", description: error.message || "Check your Client access.", variant: "destructive" });
      })
      .finally(() => { if (active) setLoadingInvitations(false); });
    return () => { active = false; };
  }, [showCustomerInvitations, open, portalClient?.id, toast]);

  useEffect(() => {
    if (!showCustomerInvitations || !open || !portalClient?.id) {
      setProfileChangeRequests([]);
      return;
    }
    let active = true;
    setLoadingProfileChanges(true);
    db.entities.ClientProfileChangeRequest.filter({ client_id: portalClient.id }, { orderBy: "-created_date", limit: 50 })
      .then(({ items }) => { if (active) setProfileChangeRequests(items); })
      .catch((error) => {
        if (active) toast({ title: "Could not load company change requests", description: error.message || "Check your Client access.", variant: "destructive" });
      })
      .finally(() => { if (active) setLoadingProfileChanges(false); });
    return () => { active = false; };
  }, [showCustomerInvitations, open, portalClient?.id, toast]);

  const allIndustries = [...DEFAULT_INDUSTRIES, ...customIndustries.filter((item) => !DEFAULT_INDUSTRIES.some((known) => known.toLowerCase() === item.toLowerCase()))];
  // A client's saved industry stays selectable even if it is not in the list.
  if (form.industry && !allIndustries.some((item) => item === form.industry)) allIndustries.push(form.industry);

  const handleAddIndustry = () => {
    const trimmed = newIndustry.trim();
    if (!trimmed) return;
    if (allIndustries.some(i => i.toLowerCase() === trimmed.toLowerCase())) {
      set("industry", trimmed);
      setNewIndustry("");
      setAddingIndustry(false);
      return;
    }
    set("industry", trimmed);
    setNewIndustry("");
    setAddingIndustry(false);
    industriesList.add(trimmed).catch((error) => toast({ title: "Industry not added to the list", description: `${error?.message || "Please try again."} This client still gets it.`, variant: "destructive" }));
  };

  const selectedPlatforms = Array.isArray(form.supported_platforms) ? form.supported_platforms : [];
  // Saved values no longer in PLATFORMS still show (ticked) so older records keep them.
  const platformOptions = [
    ...PLATFORMS,
    ...selectedPlatforms
      .filter((value) => !PLATFORMS.some((platform) => platform.value === value))
      .map((value) => ({ value, label: value.replaceAll("_", " ") })),
  ];
  const togglePlatform = (value) => set("supported_platforms", selectedPlatforms.includes(value)
    ? selectedPlatforms.filter((item) => item !== value)
    : [...selectedPlatforms, value]);
  const selectAllPlatforms = () => set("supported_platforms", platformOptions.map((platform) => platform.value));
  const clearPlatforms = () => set("supported_platforms", []);

  const allBudgetTypes = [
    ...BUDGET_TYPES,
    ...customBudgetTypes.map((label) => ({ value: label, label })),
  ];
  // Keep a client's saved custom type selectable even if it was added on another device.
  if (form.budget_type && !allBudgetTypes.some((b) => b.value === form.budget_type)) {
    allBudgetTypes.push({ value: form.budget_type, label: form.budget_type });
  }
  const BUILT_IN_AMOUNT_LABELS = { monthly: "Monthly Amount", project: "Project Budget", hourly: "Hourly Rate" };

  const handleAddBudgetType = () => {
    const trimmed = newBudgetType.trim();
    if (!trimmed) return;
    const existing = allBudgetTypes.find(
      (b) => b.label.toLowerCase() === trimmed.toLowerCase() || b.value.toLowerCase() === trimmed.toLowerCase()
    );
    if (existing) {
      set("budget_type", existing.value);
    } else {
      set("budget_type", trimmed);
      budgetTypesList.add(trimmed).catch((error) => toast({ title: "Budget type not added to the list", description: `${error?.message || "Please try again."} This client still gets it.`, variant: "destructive" }));
    }
    setNewBudgetType("");
    setAddingBudgetType(false);
  };

  const handleSave = async () => {
    if (!form.company_name.trim() || saving) return;
    const target = Number(form.monthly_content_target);
    if (!Number.isInteger(target) || target < 0) {
      toast({ title: "Invalid monthly content target", description: "Enter a non-negative whole-number target.", variant: "destructive" });
      return;
    }
    const data = {
      ...form,
      monthly_content_target: target,
      budget_amount: form.budget_amount ? Number(form.budget_amount) : undefined,
      currency: form.currency === "__default__" ? null : form.currency,
      billing_address: String(form.billing_address || "").trim(),
      tax_id: String(form.tax_id || "").replace(/\s+/g, "").toUpperCase(),
      ...(client?.id ? {} : { id: draftId }),
    };
    if (!isAdmin) {
      // Leave the stored values untouched.
      delete data.budget_type;
      delete data.budget_amount;
      delete data.currency;
      delete data.billing_address;
      delete data.tax_id;
      delete data.is_own_company;
      for (const field of INTAKE_FIELDS) delete data[field];
    } else {
      const days = String(form.intake_days ?? "").trim();
      const jobs = String(form.intake_monthly_jobs ?? "").trim();
      if ((days && !/^\d{1,3}$/.test(days)) || (jobs && (!/^\d{1,4}$/.test(jobs) || Number(jobs) < 1))) {
        toast({ title: "Check \u201cWhen this client sends work\u201d", description: "Days to finish and jobs each month must be whole numbers (jobs at least 1), or empty.", variant: "destructive" });
        return;
      }
      data.intake_days = days;
      data.intake_monthly_jobs = jobs;
    }
    setSaving(true);
    try {
      const saved = await onSave?.(data);
      if (saved?.id) setPortalClient(saved);
      onOpenChange(false);
    } catch (error) {
      console.error("Client save error:", error);
      toast({ title: "Could not save client", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const inviteCustomer = async () => {
    if (!portalClient?.id || sendingInvitation) return;
    // Checked only here: the invitation boxes are optional and never stop Save Changes.
    const email = invitationEmail.trim();
    if (!INVITE_EMAIL.test(email)) {
      setInvitationError(email ? "Enter a full email address, like name@company.in." : "Enter the customer's email address.");
      return;
    }
    setInvitationError("");
    const clientName = portalClient.company_name || portalClient.name || "this client";
    if (!(await confirmInvitation({ email, name: invitationName.trim(), client: clientName }))) return;
    setSendingInvitation(true);
    try {
      const result = await customerPortalService.sendInvitation({
        client_record_id: portalClient.id,
        email,
        full_name: invitationName.trim(),
      });
      if (result?.invitation) setInvitations((current) => [result.invitation, ...current]);
      setInvitationEmail("");
      setInvitationName("");
      toast({ title: "Invitation sent", description: "The customer will receive a secure activation link by email." });
    } catch (error) {
      toast({ title: "Could not send invitation", description: error.message || "Please retry.", variant: "destructive" });
    } finally {
      setSendingInvitation(false);
    }
  };

  const revokeCustomerInvitation = async (invitationId) => {
    try {
      await customerPortalService.revokeInvitation(invitationId);
      setInvitations((current) => current.map((item) => item.id === invitationId ? { ...item, status: "revoked" } : item));
      toast({ title: "Invitation revoked" });
    } catch (error) {
      toast({ title: "Could not revoke invitation", description: error.message || "Please retry.", variant: "destructive" });
    }
  };

  const reviewProfileChangeRequest = async (request, approve) => {
    if (reviewingRequestId) return;
    setReviewingRequestId(request.id);
    try {
      if (approve) {
        const changes = request.requested_changes || {};
        const savedClient = await db.entities.Client.update(portalClient.id, {
          ...(Object.hasOwn(changes, "legal_name") ? { legal_name: changes.legal_name } : {}),
          ...(Object.hasOwn(changes, "tax_registration_number") ? { tax_registration_number: changes.tax_registration_number } : {}),
          ...(Object.hasOwn(changes, "billing_details") ? { billing_details: changes.billing_details } : {}),
        });
        setPortalClient(savedClient);
      }
      await db.entities.ClientProfileChangeRequest.update(request.id, {
        status: approve ? "approved" : "rejected",
        reviewed_by: user?.id || "",
        reviewed_at: new Date().toISOString(),
      });
      setProfileChangeRequests((current) => current.map((item) => item.id === request.id
        ? { ...item, status: approve ? "approved" : "rejected" }
        : item));
      toast({ title: approve ? "Company details updated" : "Change request rejected" });
    } catch (error) {
      toast({ title: "Could not review change request", description: error.message || "Please retry.", variant: "destructive" });
    } finally {
      setReviewingRequestId("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-lg flex-col gap-0 p-0 max-sm:p-0">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>{client ? "Edit Client" : "New Client"}</DialogTitle>
        </DialogHeader>

        <form
          id="client-dialog-form"
          className="grid flex-1 gap-4 overflow-y-auto px-6 py-4"
          onSubmit={(event) => { event.preventDefault(); handleSave(); }}
        >
          {/* Company name */}
          <div className="grid gap-1.5">
            <Label>Company Name *</Label>
            <Input value={form.company_name} onChange={e => set("company_name", e.target.value)} placeholder="Kochi Foods Pvt Ltd" autoFocus />
          </div>

          {/* Contact + Email */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Contact Person</Label>
              <Input value={form.contact_person} onChange={e => set("contact_person", e.target.value)} placeholder="Anjali Menon" />
            </div>
            <div className="grid gap-1.5">
              <Label>Email</Label>
              <Input type="email" value={form.email} onChange={e => set("email", e.target.value)} placeholder="contact@kochifoods.in" />
            </div>
          </div>

          {/* Phone + WhatsApp */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Phone</Label>
              <Input value={form.phone} onChange={e => set("phone", e.target.value)} placeholder="+91 98470 12345" />
            </div>
            <div className="grid gap-1.5">
              <Label>WhatsApp</Label>
              <Input value={form.whatsapp_number} onChange={e => set("whatsapp_number", e.target.value)} placeholder="+91 98470 12345" />
            </div>
          </div>

          {/* Industry + Status */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Industry</Label>
              {addingIndustry ? (
                <div className="flex gap-1.5">
                  <Input
                    value={newIndustry}
                    onChange={e => setNewIndustry(e.target.value)}
                    placeholder="New industry type…"
                    autoFocus
                    onKeyDown={e => {
                      if (e.key === "Enter") { e.preventDefault(); handleAddIndustry(); }
                      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAddingIndustry(false); }
                    }}
                    className="flex-1"
                  />
                  <Button type="button" size="icon" variant="ghost" onClick={handleAddIndustry} className="shrink-0">
                    <Plus className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" onClick={() => setAddingIndustry(false)} className="shrink-0">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="flex gap-1.5">
                  <Select value={form.industry} onValueChange={v => set("industry", v)}>
                    <SelectTrigger className="flex-1"><SelectValue placeholder="Select industry" /></SelectTrigger>
                    <SelectContent>
                      {allIndustries.map(i => (
                        <SelectItem key={i} value={i}>{i}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {industriesList.canEdit && (
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      onClick={() => setAddingIndustry(true)}
                      title="Add new industry"
                      aria-label="Add new industry"
                      className="shrink-0"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUSES.map(s => (
                    <SelectItem key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {isAdmin && (
            <div className="grid gap-1 rounded-lg border border-border p-3">
              <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
                <input type="checkbox" className="h-4 w-4 shrink-0 accent-emerald-600" checked={form.is_own_company === true} onChange={(event) => set("is_own_company", event.target.checked)} />
                Our own company
              </label>
              <p className="text-xs text-muted-foreground">
                Work for the agency itself. New time on its tasks starts as non-billable, and its hours are left out of Unbilled hours. Time already logged is not changed.
              </p>
              {form.is_own_company && ownCompany && ownCompany.id !== client?.id && (
                <p role="status" className="text-xs font-medium text-amber-800 dark:text-amber-300">
                  {ownCompany.company_name || "Another client"} is marked as our own company now. Saving moves the mark to this client.
                </p>
              )}
            </div>
          )}

          {isAdmin && (
            <IntakeSection form={form} set={set} users={users} client={client} open={open} />
          )}

          {/* Website */}
          <div className="grid gap-1.5">
            <Label>Website</Label>
            <Input value={form.website} onChange={e => set("website", e.target.value)} placeholder="https://kochifoods.in" />
          </div>

          {/* Budget and currency: admins only */}
          {isAdmin && (<>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Budget Type</Label>
              {addingBudgetType ? (
                <div className="flex gap-1.5">
                  <Input
                    value={newBudgetType}
                    onChange={e => setNewBudgetType(e.target.value)}
                    placeholder="New budget type…"
                    autoFocus
                    onKeyDown={e => {
                      if (e.key === "Enter") { e.preventDefault(); handleAddBudgetType(); }
                      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAddingBudgetType(false); }
                    }}
                    className="flex-1"
                  />
                  <Button type="button" size="icon" variant="ghost" onClick={handleAddBudgetType} className="shrink-0" title="Add budget type">
                    <Plus className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" onClick={() => setAddingBudgetType(false)} className="shrink-0" title="Cancel">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="flex gap-1.5">
                  <Select value={form.budget_type} onValueChange={v => set("budget_type", v)}>
                    <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {allBudgetTypes.map(b => (
                        <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    onClick={() => setAddingBudgetType(true)}
                    title="Add new budget type"
                    className="shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
            {form.budget_type !== "none" && (
              <div className="grid gap-1.5">
                <Label>
                  {BUILT_IN_AMOUNT_LABELS[form.budget_type] || `${form.budget_type} Amount`}
                  {` (${currencyLabel(form.currency && form.currency !== "__default__" ? form.currency : currencyCode())})`}
                </Label>
                <Input
                  type="number"
                  min="0"
                  value={form.budget_amount}
                  onChange={e => set("budget_amount", e.target.value)}
                  placeholder={form.budget_type === "hourly" ? "150" : "5000"}
                />
              </div>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label>Client currency</Label>
            <Select value={form.currency || "__default__"} onValueChange={(value) => set("currency", value)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__default__">Use workspace currency</SelectItem>
                {CURRENCIES.map((currency) => <SelectItem key={currency} value={currency}>{currency}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">New invoices, proposals, projects and income for this client use it. Existing records keep their own currency.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="client-billing-address">Billing address</Label>
              <Textarea id="client-billing-address" rows={2} maxLength={500} value={form.billing_address || ""} onChange={(event) => set("billing_address", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="client-tax-id">Client GSTIN or TRN</Label>
              <Input id="client-tax-id" value={form.tax_id || ""} onChange={(event) => set("tax_id", event.target.value)} />
            </div>
            <p className="self-end text-xs text-muted-foreground">Printed on invoices. An invoice keeps the details it was sent with.</p>
          </div>
          </>)}

          <section className="grid gap-3 rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">Content planning</h3>
            <LogoUploader label="Client logo" value={form.logo_url || ""} onChange={(value) => set("logo_url", value)} target={{ entity: "Client", recordId: client?.id || draftId }} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="client-content-target">Monthly content target</Label>
                <Input id="client-content-target" type="number" min="0" step="1" value={form.monthly_content_target ?? 0} onChange={(event) => set("monthly_content_target", event.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>Account manager</Label>
                <Select value={form.account_manager_id || "__none__"} onValueChange={(value) => set("account_manager_id", value === "__none__" ? "" : value)}>
                  <SelectTrigger><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Unassigned</SelectItem>
                    {users.map((member) => <SelectItem key={member.id} value={member.id}>{member.full_name || member.email}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div role="group" aria-labelledby="client-platforms-label" className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span id="client-platforms-label" className="text-sm font-medium">Supported platforms</span>
                <div className="flex items-center gap-3 text-xs">
                  <button type="button" className="font-medium text-primary hover:underline" onClick={selectAllPlatforms}>Select all</button>
                  <button type="button" className="font-medium text-muted-foreground hover:underline" onClick={clearPlatforms}>Clear</button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-x-4 gap-y-2 min-[360px]:grid-cols-2 sm:grid-cols-3">
                {platformOptions.map((platform) => (
                  <label key={platform.value} className="flex min-w-0 items-start gap-2 text-sm leading-tight">
                    <input
                      type="checkbox"
                      className="mt-0.5 shrink-0 accent-emerald-600"
                      checked={selectedPlatforms.includes(platform.value)}
                      onChange={() => togglePlatform(platform.value)}
                    />
                    <span className="break-words">{platform.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </section>

          {/* Notes */}
          <div className="grid gap-1.5">
            <Label>Notes</Label>
            <Textarea value={form.notes} onChange={e => set("notes", e.target.value)} rows={3} placeholder="Internal notes about this client…" />
          </div>
          {showCustomerInvitations && client && (
            <section className="grid gap-3 rounded-lg border border-border p-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">Customer portal (optional)</h3>
                  {portalStatus && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">{portalLabel(portalStatus)}</span>}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Most clients never need one: they send work by the request link or WhatsApp. If you want, invite them to a private portal. The first accepted invitation becomes the account owner.</p>
              </div>
              {portalClient?.id ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5"><Label htmlFor="portal-invite-name">Customer name</Label><Input id="portal-invite-name" name="portal-invite-name" {...NO_AUTOFILL} {...OUTSIDE_SAVE} value={invitationName} onChange={(event) => setInvitationName(event.target.value)} maxLength={100} /></div>
                    <div className="grid gap-1.5"><Label htmlFor="portal-invite-email">Email</Label><Input id="portal-invite-email" name="portal-invite-email" type="text" inputMode="email" {...NO_AUTOFILL} {...OUTSIDE_SAVE} value={invitationEmail} onChange={(event) => { setInvitationEmail(event.target.value); setInvitationError(""); }} aria-invalid={invitationError ? true : undefined} aria-describedby={invitationError ? "portal-invite-error" : undefined} /></div>
                  </div>
                  {invitationError && <p id="portal-invite-error" role="alert" className="text-xs text-destructive">{invitationError}</p>}
                  <Button type="button" onClick={inviteCustomer} disabled={sendingInvitation || !invitationEmail.trim()}>
                    {sendingInvitation ? "Sending invitation..." : "Send customer invitation"}
                  </Button>
                  {loadingInvitations ? <p className="text-xs text-muted-foreground">Loading portal accounts…</p> : (
                    <ul className="space-y-2">
                      {shownInvitations.map((invitation) => (
                        <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs">
                          <span className="min-w-0">
                            <span className="font-medium">{invitation.full_name || invitation.email}{invitation.customer_owner ? " · owner" : ""}</span>
                            {invitation.full_name && <span className="block break-all text-muted-foreground">{invitation.email}</span>}
                          </span>
                          <span className="flex items-center gap-2 capitalize text-muted-foreground">
                            {invitation.status}
                            {["pending", "sent", "failed"].includes(invitation.status) && (
                              <button type="button" className="font-medium text-destructive hover:underline" onClick={() => revokeCustomerInvitation(invitation.id)}>Revoke</button>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {!loadingInvitations && invitationLists.history.length > 0 && (
                    <Button type="button" size="sm" variant="ghost" className="justify-self-start" aria-expanded={showInvitationHistory} onClick={() => setShowInvitationHistory((shown) => !shown)}>
                      {showInvitationHistory ? "Hide history" : `Show history (${invitationLists.history.length})`}
                    </Button>
                  )}
                  {!loadingInvitations && invitations.length === 0 && <p className="text-xs text-muted-foreground">No portal. Nothing more is needed.</p>}
                  <div className="border-t pt-3">
                    <h4 className="text-sm font-semibold">Legal and billing change requests</h4>
                    {loadingProfileChanges ? <p className="mt-2 text-xs text-muted-foreground">Loading requests…</p> : profileChangeRequests.length ? (
                      <ul className="mt-2 space-y-2">
                        {profileChangeRequests.map((request) => (
                          <li key={request.id} className="rounded-md border bg-background p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs capitalize text-muted-foreground">{request.status || "pending"} · {request.created_date ? new Date(request.created_date).toLocaleDateString() : ""}</span>
                              {request.status === "pending" && (
                                <span className="flex gap-2">
                                  <button type="button" className="text-xs font-medium text-emerald-700 hover:underline" onClick={() => reviewProfileChangeRequest(request, true)} disabled={Boolean(reviewingRequestId)}>Approve</button>
                                  <button type="button" className="text-xs font-medium text-destructive hover:underline" onClick={() => reviewProfileChangeRequest(request, false)} disabled={Boolean(reviewingRequestId)}>Reject</button>
                                </span>
                              )}
                            </div>
                            <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
                              {Object.entries(request.requested_changes || {}).map(([field, value]) => (
                                <div key={field}><dt className="capitalize text-muted-foreground">{field.replaceAll("_", " ")}</dt><dd className="break-words">{value}</dd></div>
                              ))}
                            </dl>
                            {request.reason && <p className="mt-2 text-xs text-muted-foreground">Reason: {request.reason}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-2 text-xs text-muted-foreground">No legal or billing changes requested.</p>}
                  </div>
                </>
              ) : <p className="text-xs text-muted-foreground">Save this Client record before sending a portal invitation.</p>}
            </section>
          )}
        </form>

        <DialogFooter className="border-t px-6 py-4 max-sm:static max-sm:mb-0">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="submit" form="client-dialog-form" disabled={!form.company_name.trim() || saving}>
            {saving ? "Saving…" : null}
            {!saving && (client ? "Save Changes" : "Create Client")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "When this client sends work" (admins only). */
function IntakeSection({ form, set, users, client, open }) {
  const [projects, setProjects] = useState([]);
  const [intakes, setIntakes] = useState([]);
  useEffect(() => {
    if (!open || !client?.id) { setProjects([]); setIntakes([]); return undefined; }
    let active = true;
    db.entities.Project.filter({ client_id: client.id }).then((result) => { if (active) setProjects(result.items || []); }, () => {});
    db.entities.RequestIntake.filter({ client_id: client.id }, { limit: 1000 }).then((result) => { if (active) setIntakes(result.items || []); }, () => {});
    return () => { active = false; };
  }, [open, client?.id]);
  const plan = client?.id ? planUsage({ ...client, intake_monthly_jobs: form.intake_monthly_jobs }, intakes) : null;
  const staffChoices = users.filter((member) => member.role !== "customer" && (member.status || "active") === "active");
  return (
    <fieldset className="grid gap-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">When this client sends work</legend>
      <div className="grid gap-2" role="radiogroup" aria-label="When this client sends work">
        {INTAKE_MODES.map((mode) => (
          <label key={mode.value} className="flex min-h-11 items-start gap-3 text-sm">
            <input type="radio" name="intake_mode" className="mt-1 h-4 w-4 accent-emerald-600" checked={form.intake_mode === mode.value} onChange={() => set("intake_mode", mode.value)} />
            <span><span className="font-medium">{mode.label}</span><span className="block text-xs text-muted-foreground">{mode.hint}</span></span>
          </label>
        ))}
      </div>
      {suggestStraightToTask(form) && (
        <p role="note" className="rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
          This client is on a monthly retainer. You may want Straight to task.{" "}
          <button type="button" className="font-medium underline" onClick={() => set("intake_mode", "task")}>Use Straight to task</button>
        </p>
      )}
      {form.intake_mode === "task" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="intake-staff">Staff member</Label>
            <select id="intake-staff" className="h-11 rounded-md border bg-background px-3 text-sm" value={form.intake_staff_id} onChange={(event) => set("intake_staff_id", event.target.value)}>
              <option value="">Nobody yet (I will choose)</option>
              {staffChoices.map((member) => <option key={member.id} value={member.id}>{member.full_name || member.email}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="intake-project">Project (optional)</Label>
            <select id="intake-project" className="h-11 rounded-md border bg-background px-3 text-sm" value={form.intake_project_id} onChange={(event) => set("intake_project_id", event.target.value)}>
              <option value="">No project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="intake-days">Days to finish, if no date is given</Label>
            <Input id="intake-days" inputMode="numeric" value={form.intake_days} onChange={(event) => set("intake_days", event.target.value)} placeholder="For example 3" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="intake-jobs">Jobs included each month (optional)</Label>
            <Input id="intake-jobs" inputMode="numeric" value={form.intake_monthly_jobs} onChange={(event) => set("intake_monthly_jobs", event.target.value)} placeholder="No limit" />
            {plan && <p className="text-xs text-muted-foreground">{plan.label}</p>}
          </div>
        </div>
      )}
    </fieldset>
  );
}
