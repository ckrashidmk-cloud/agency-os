import { db } from "@/lib/dataClient";
import { confirmAction } from "@/components/ConfirmDialog";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resolveSettingsSection, settingsSection, visibleSettingsGroups } from "@/lib/settingsSections";
import UnsavedChangesBar, { useLeaveGuard } from "@/components/UnsavedChangesBar";
import { changedFields, hasChanges, rebaseForm, saveWithoutOverwriting, SaveConflictError } from "@/lib/unsavedChanges";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { APP_MODULES, useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { AlertCircle, ArrowUpRight, Check, GitBranch, KeyRound, Plug, ShieldCheck, Users, Workflow, RefreshCw, Shield, ExternalLink, FolderLock } from "lucide-react";
import { migrateLegacyBrowserRecords } from "@/lib/legacyDataMigration";
import { emailSettingsService } from "@/lib/emailSettingsService";
import TechnicalDetails from "@/components/settings/TechnicalDetails";
import { BANK_FIELDS, BANK_FORM_KEYS, BANK_FORM_LABELS, EMPTY_BANK_FORM, privateSettingsService } from "@/lib/privateSettingsService";
import { authSettingsService } from "@/lib/authSettingsService";
import { isDevelopmentAuthBypass, isSupabaseConfigured } from "@/lib/supabaseClient";
import NotificationSettingsPanel from "@/components/notifications/NotificationSettingsPanel";
import UserSettingsPanel from "@/components/settings/UserSettingsPanel";
import EmailSettingsPanel from "@/components/settings/EmailSettingsPanel";
import { withTimeout } from "@/lib/withTimeout";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { currencyOptionLabel, currencySymbol, formatCurrency } from "@/lib/format";
import { recordsWithOtherBase } from "@/lib/money";
import { PREFIX_PATTERN, sampleNumber } from "@/lib/invoices";
import FileMigrationPanel from "@/components/settings/FileMigrationPanel";
import BackupPanel from "@/components/settings/BackupPanel";

// Records that can store a base amount in the workspace currency.
const BASE_AMOUNT_ENTITIES = [
  { entity: "Invoice", one: "invoice", many: "invoices", name: (r) => r.invoice_number },
  { entity: "Income", one: "income entry", many: "income entries", name: (r) => r.date_received },
  { entity: "Project", one: "project", many: "projects", name: (r) => r.name },
];

/**
 * Why the default currency cannot change to `next`, or "" when it can. Stored base
 * amounts are not converted, so a change is blocked while any is in another currency.
 */
export async function currencyChangeBlocker(next, client = db) {
  const lists = await Promise.all(BASE_AMOUNT_ENTITIES.map(({ entity }) => client.entities[entity].list("-created_date", 5000)));
  const parts = [];
  BASE_AMOUNT_ENTITIES.forEach((kind, index) => {
    const blocking = recordsWithOtherBase(lists[index], next);
    if (!blocking.length) return;
    const names = blocking.slice(0, 3).map(kind.name).filter(Boolean).join(", ");
    parts.push(`${blocking.length} ${blocking.length === 1 ? kind.one : kind.many}${names ? ` (${names}${blocking.length > 3 ? ", …" : ""})` : ""}`);
  });
  if (!parts.length) return "";
  return `${parts.join(", ")} store amounts converted to the current currency. Those amounts are not converted, so the currency cannot change while they exist.`;
}


const CURRENCIES = ["INR", "USD", "EUR", "GBP", "CAD", "AUD", "AED", "SGD"];
const PREVIEW_AMOUNT = 100000;
const LANGUAGES = [
  { value: "en-US", label: "English (United States)" },
  { value: "en-GB", label: "English (United Kingdom)" },
  { value: "en-IN", label: "English (India)" },
];
const DEFAULT_FORM = {
  workspace_name: "Agency OS",
  legal_name: "",
  business_address: "",
  gstin: "",
  uae_trn: "",
  website: "",
  agency_email: "",
  agency_phone: "",
  default_language: "en-US",
  date_format: "dd MMM yyyy",
  timezone: "Asia/Kolkata",
  default_currency: "INR",
  currency_display: "symbol",
  default_landing_page: "/",
  portal_hide_assignee_names: false,
  proposal_default_terms: "",
  invoice_prefix: "INV",
  proforma_prefix: "PI",
  payslip_prefix: "PS",
  enabled_modules: {},
};
const FORM_KEYS = Object.keys(DEFAULT_FORM);
const FIELD_LABELS = {
  workspace_name: "Workspace name",
  legal_name: "Legal name",
  business_address: "Address",
  gstin: "GSTIN",
  uae_trn: "UAE TRN",
  website: "Website",
  agency_email: "Agency contact email",
  agency_phone: "Agency contact phone",
  default_language: "Default language",
  date_format: "Date format",
  timezone: "Timezone",
  default_currency: "Default currency",
  currency_display: "Show currency as",
  default_landing_page: "Default landing page",
  portal_hide_assignee_names: "Hide staff names in the customer portal",
  proposal_default_terms: "Default proposal terms",
  invoice_prefix: "Invoice number prefix",
  proforma_prefix: "Proforma number prefix",
  payslip_prefix: "Payslip number prefix",
  enabled_modules: "Modules",
};
const AUTH_LABELS = {
  google_login_enabled: "Google login",
  email_password_enabled: "Email and password login",
  email_verification_required: "Require verified email",
  staff_invitations_enabled: "Staff invitations",
};
// How each field is tidied before it is saved.
const CLEAN = {
  workspace_name: (value) => String(value || "").trim() || "Agency OS",
  legal_name: (value) => String(value || "").trim(),
  business_address: (value) => String(value || "").trim().slice(0, 500),
  gstin: (value) => String(value || "").replace(/\s+/g, "").toUpperCase(),
  uae_trn: (value) => String(value || "").replace(/\s+/g, ""),
  website: (value) => String(value || "").trim(),
  agency_email: (value) => String(value || "").trim(),
  agency_phone: (value) => String(value || "").trim(),
  timezone: (value) => String(value || "").trim() || "Asia/Kolkata",
  currency_display: (value) => (value === "code" ? "code" : "symbol"),
  proposal_default_terms: (value) => String(value || "").slice(0, 5000),
  invoice_prefix: (value) => String(value || "").trim().toUpperCase(),
  proforma_prefix: (value) => String(value || "").trim().toUpperCase(),
  payslip_prefix: (value) => String(value || "").trim().toUpperCase(),
};
const CLEAN_BANK = Object.fromEntries(BANK_FORM_KEYS.map((key) => [key, /_(ifsc|iban|swift)$/.test(key)
  ? (value) => String(value || "").replace(/\s+/g, "").toUpperCase()
  : (value) => String(value || "").trim()]));

/** A message for the first changed field that is not valid, or "". */
function invalidField(changes, form = {}) {
  const checks = {
    agency_email: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Check the agency email: enter a valid email address."],
    gstin: [/^[0-9]{2}[A-Z0-9]{13}$/, "Check the GSTIN: it has 15 letters and digits, starting with 2 digits."],
    uae_trn: [/^[0-9]{15}$/, "Check the UAE TRN: it has 15 digits."],
    website: [/^(https?:\/\/)?[^\s/]+\.[^\s]+$/, "Check the website address, for example agency.com."],
    india_ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, "Check the IFSC: 11 characters, such as HDFC0001234."],
    uae_iban: [/^AE[0-9]{21}$/, "Check the IBAN: AE followed by 21 digits."],
    uae_swift: [/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, "Check the SWIFT / BIC code: 8 or 11 letters and digits."],
    invoice_prefix: [PREFIX_PATTERN, "Check the invoice prefix: 1 to 3 capital letters or digits, such as INV. This keeps numbers within 16 characters."],
    proforma_prefix: [PREFIX_PATTERN, "Check the proforma prefix: 1 to 3 capital letters or digits, such as PI."],
    payslip_prefix: [PREFIX_PATTERN, "Check the payslip prefix: 1 to 3 capital letters or digits, such as PS."],
  };
  if (changes.invoice_prefix != null && changes.invoice_prefix === "") return "Enter an invoice prefix, such as INV.";
  if (changes.proforma_prefix != null && changes.proforma_prefix === "") return "Enter a proforma prefix, such as PI.";
  if (changes.payslip_prefix != null && changes.payslip_prefix === "") return "Enter a payslip prefix, such as PS.";
  const invoicePrefix = String(changes.invoice_prefix ?? form.invoice_prefix ?? "INV").toUpperCase();
  const proformaPrefix = String(changes.proforma_prefix ?? form.proforma_prefix ?? "PI").toUpperCase();
  if ((changes.invoice_prefix || changes.proforma_prefix) && invoicePrefix === proformaPrefix) return "Use different prefixes for invoices and proformas, so their numbers never clash.";
  for (const [key, [pattern, message]] of Object.entries(checks)) {
    if (changes[key] && !pattern.test(changes[key])) return message;
  }
  return "";
}

const formFromSettings = (settings) => ({ ...DEFAULT_FORM, ...settings, enabled_modules: { ...settings.enabled_modules } });
const DEFAULT_AUTH_SETTINGS = {
  google_login_enabled: true,
  email_password_enabled: true,
  email_verification_required: true,
  staff_invitations_enabled: true,
};

function SettingsCard({ title, description, children, icon: Icon }) {
  return (
    <section className="rounded-xl border border-emerald-950/10 bg-card shadow-sm">
      <div className="flex items-start gap-3 border-b border-border px-5 py-4">
        {Icon && <span className="mt-0.5 rounded-lg bg-emerald-50 p-2 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"><Icon className="h-4 w-4" /></span>}
        <div>
          <h2 className="font-semibold">{title}</h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** The section list: a side list from md up, a dropdown on phones. */
function SettingsNav({ groups, current, onChoose }) {
  const currentLabel = settingsSection(current)?.label;
  return (
    <>
      <div className="mb-4 md:hidden">
        <label htmlFor="settings-section-select" className="sr-only">Settings section</label>
        <Select value={current} onValueChange={onChoose}>
          <SelectTrigger id="settings-section-select" aria-label="Settings section"><SelectValue>{currentLabel}</SelectValue></SelectTrigger>
          <SelectContent>
            {groups.map((group) => (
              <SelectGroup key={group.label}>
                <SelectLabel>{group.label}</SelectLabel>
                {group.sections.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <nav aria-label="Settings sections" className="hidden md:block">
        <div className="sticky top-4 space-y-4">
          {groups.map((group) => (
            <div key={group.label} role="group" aria-labelledby={`settings-group-${slug(group.label)}`}>
              <p id={`settings-group-${slug(group.label)}`} className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{group.label}</p>
              <ul className="space-y-0.5">
                {group.sections.map((item) => (
                  <li key={item.id}>
                    <Link
                      to={`/settings/${item.id}`}
                      aria-current={item.id === current ? "page" : undefined}
                      className={`block rounded-md px-3 py-2 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${item.id === current ? "bg-accent font-medium text-foreground" : "text-muted-foreground"}`}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </nav>
    </>
  );
}

function EmailStatusBadge({ status, onRetry }) {
  if (status.state === "checking") {
    return <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground" role="status">Checking…</span>;
  }
  if (status.state === "ok") {
    return <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" role="status">Working</span>;
  }
  if (status.state === "issues") {
    return <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100" role="status">Needs setup</span>;
  }
  return (
    <span className="flex items-center gap-2" role="status">
      <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">Could not check</span>
      <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
    </span>
  );
}

// Sections edited through the shared workspace form and saved together.
const WORKSPACE_FORM_SECTIONS = ["business", "region", "proposal-terms", "invoices", "modules", "team-access"];

function AdminShortcut({ to, children }) {
  return <Button asChild variant="outline" className="gap-2"><Link to={to}>{children}<ArrowUpRight className="h-4 w-4" /></Link></Button>;
}

export default function Settings() {
  const { user } = useAuth();
  const isPreview = isDevelopmentAuthBypass;
  const isAdminUser = user?.role === "admin" && !isPreview;
  const { section: requestedSection } = useParams();
  const navigate = useNavigate();
  const section = resolveSettingsSection(requestedSection, isAdminUser);
  const currentMeta = settingsSection(section.id);
  const groups = visibleSettingsGroups(isAdminUser);
  const goTo = (id) => navigate(`/settings/${id}`);
  const { settings, loading, error, saveSettings, reloadSettings } = useWorkspaceSettings();
  const { toast } = useToast();
  const [form, setForm] = useState(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [confirmCurrencyOpen, setConfirmCurrencyOpen] = useState(false);
  const [workflows, setWorkflows] = useState([]);
  const [workflowLoading, setWorkflowLoading] = useState(true);
  const [workflowError, setWorkflowError] = useState("");
  const [migratingLegacyData, setMigratingLegacyData] = useState(false);
  const [migrationResult, setMigrationResult] = useState("");
  const [authSettings, setAuthSettings] = useState(DEFAULT_AUTH_SETTINGS);
  const [savedAuthSettings, setSavedAuthSettings] = useState(DEFAULT_AUTH_SETTINGS);
  const [authProviders, setAuthProviders] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authSaving, setAuthSaving] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authErrorDetail, setAuthErrorDetail] = useState("");
  const [authCheckedAt, setAuthCheckedAt] = useState("");
  const savedAuthRef = useRef(DEFAULT_AUTH_SETTINGS);
  const [authLoaded, setAuthLoaded] = useState(false);
  // Bank details: admin-only, stored apart from workspace settings.
  const [bank, setBank] = useState(EMPTY_BANK_FORM);
  const [bankBaseline, setBankBaseline] = useState(EMPTY_BANK_FORM);
  const bankBaselineRef = useRef(EMPTY_BANK_FORM);
  // checking, ready, unavailable (not set up yet) or error.
  const [bankStatus, setBankStatus] = useState({ state: "checking" });
  // Email sending status for Integrations: checking, ok, issues or unknown (could not check).
  const [emailStatus, setEmailStatus] = useState({ state: "checking" });

  // The values as last loaded or saved. The form is compared with these, and only
  // the differences are saved.
  const baseline = useMemo(() => formFromSettings(settings), [settings]);
  const previousBaseline = useRef(DEFAULT_FORM);
  const [saveError, setSaveError] = useState("");
  const [authSaveError, setAuthSaveError] = useState("");
  // Newer stored values replace only the fields that have not been edited here.
  useEffect(() => {
    // Read the old values now: React may run the updater after the ref changes.
    const previous = previousBaseline.current;
    previousBaseline.current = baseline;
    setForm((current) => rebaseForm(current, previous, baseline, FORM_KEYS));
  }, [baseline]);

  const loadWorkflows = async () => {
    setWorkflowLoading(true);
    setWorkflowError("");
    if (!isAdminUser) {
      setWorkflowLoading(false);
      return;
    }
    if (isPreview) {
      setWorkflowError("Workflow settings require a signed-in administrator and the configured database.");
      setWorkflowLoading(false);
      return;
    }
    try {
      const [workflowRows, stageRows] = await withTimeout(Promise.all([
        db.entities.Workflow.list("-created_date", 500),
        db.entities.WorkflowStage.list("order_index", 2000),
      ]), "Workflow settings request timed out. Check your connection and retry.");
      const stagesByWorkflow = new Map();
      stageRows.forEach((stage) => stagesByWorkflow.set(stage.workflow_id, (stagesByWorkflow.get(stage.workflow_id) || 0) + 1));
      setWorkflows(workflowRows.map((workflow) => ({ ...workflow, stage_count: stagesByWorkflow.get(workflow.id) || 0 })));
    } catch (loadError) {
      console.error("Settings workflow load failed:", loadError);
      setWorkflowError(loadError?.message || "Workflow configuration could not be loaded.");
    } finally {
      setWorkflowLoading(false);
    }
  };

  useEffect(() => { loadWorkflows(); }, [isAdminUser]);

  const loadAuthSettings = async () => {
    setAuthLoading(true);
    setAuthError("");
    setAuthErrorDetail("");
    if (!isAdminUser) {
      setAuthLoading(false);
      return;
    }
    if (isPreview) {
      setAuthError("Authentication settings require a signed-in administrator. Values shown here are not live configuration.");
      setAuthLoading(false);
      return;
    }
    try {
      const result = await withTimeout(
        authSettingsService.getAdmin(),
        "Authentication settings request timed out. Check your connection and retry.",
      );
      const stored = { ...DEFAULT_AUTH_SETTINGS, ...result.settings };
      // Keep any switches changed here; take the stored value for the rest.
      const previous = savedAuthRef.current;
      savedAuthRef.current = stored;
      setAuthSettings((current) => rebaseForm(current, previous, stored));
      setSavedAuthSettings(stored);
      setAuthProviders(result.providers);
      setAuthLoaded(true);
      setAuthCheckedAt(new Date().toLocaleString());
    } catch (loadError) {
      console.error("Authentication settings load failed:", loadError);
      setAuthError(loadError.message || "Sign-in settings could not be loaded.");
      setAuthErrorDetail(loadError.technical || "");
    } finally {
      setAuthLoading(false);
    }
  };

  useEffect(() => { loadAuthSettings(); }, [isAdminUser]);

  const loadBank = async () => {
    if (!isAdminUser) return;
    setBankStatus({ state: "checking" });
    try {
      const result = await withTimeout(privateSettingsService.load(), "Bank details took too long to load.");
      if (!result.available) {
        setBankStatus({ state: "unavailable" });
        return;
      }
      const previous = bankBaselineRef.current;
      bankBaselineRef.current = result.bank;
      setBank((current) => rebaseForm(current, previous, result.bank, BANK_FORM_KEYS));
      setBankBaseline(result.bank);
      setBankStatus({ state: "ready" });
    } catch (loadError) {
      console.error("Bank details load failed:", loadError);
      setBankStatus({ state: "error", message: loadError?.message || "", technical: loadError?.technical || "" });
    }
  };

  useEffect(() => { loadBank(); }, [isAdminUser]);

  const loadEmailStatus = async () => {
    setEmailStatus({ state: "checking" });
    try {
      const result = await withTimeout(emailSettingsService.load(), "The email check took too long.", 20000);
      const status = result?.status;
      if (!status) setEmailStatus({ state: "unknown", error: "No status was returned." });
      else if (status.configurationVerified) setEmailStatus({ state: "ok" });
      else setEmailStatus({ state: "issues", issues: status.configurationIssues || [] });
    } catch (loadError) {
      console.error("Email status check failed:", loadError);
      setEmailStatus({ state: "unknown", error: loadError?.message || "", technical: loadError?.technical || "" });
    }
  };

  // Checked when Integrations is opened, so other sections do not wait for it.
  useEffect(() => {
    if (isAdminUser && section.id === "integrations") loadEmailStatus();
  }, [isAdminUser, section.id]);

  const saveAuthSettings = async () => {
    if (authSaving) return;
    setAuthSaving(true);
    setAuthSaveError("");
    try {
      const result = await saveWithoutOverwriting({
        changes: changedFields(authSettings, savedAuthSettings, Object.keys(DEFAULT_AUTH_SETTINGS)),
        baseline: savedAuthSettings,
        labels: AUTH_LABELS,
        loadStored: async () => ({ ...DEFAULT_AUTH_SETTINGS, ...(await authSettingsService.getAdmin()).settings }),
        save: (changes, stored) => authSettingsService.update({ ...stored, ...changes }),
      });
      const saved = { ...DEFAULT_AUTH_SETTINGS, ...result.settings };
      setAuthSettings(saved);
      setSavedAuthSettings(saved);
      savedAuthRef.current = saved;
      setAuthProviders(result.providers);
      toast({ title: "Authentication settings saved", description: "Application sign-in and invitation rules were updated." });
    } catch (saveError) {
      console.error("Authentication settings save failed:", saveError);
      setAuthSaveError(saveError.message || "Sign-in settings could not be saved. Please try again.");
      if (saveError instanceof SaveConflictError) loadAuthSettings();
    } finally {
      setAuthSaving(false);
    }
  };

  const resetAuthSettings = () => {
    setAuthSettings(savedAuthSettings);
    setAuthSaveError("");
  };

  const formChanges = changedFields(form, baseline, FORM_KEYS);
  const bankChanges = bankStatus.state === "ready" ? changedFields(bank, bankBaseline, BANK_FORM_KEYS) : {};
  const formDirty = !isPreview && (Object.keys(formChanges).length > 0 || Object.keys(bankChanges).length > 0);
  const authDirty = !isPreview && hasChanges(authSettings, savedAuthSettings, Object.keys(DEFAULT_AUTH_SETTINGS));
  const discardForm = () => {
    setForm(baseline);
    setBank(bankBaseline);
    setSaveError("");
  };
  useLeaveGuard(formDirty || authDirty, {
    // The workspace sections share one form, so moving between them keeps the edits.
    allow: (path) => !authDirty && WORKSPACE_FORM_SECTIONS.some((id) => path === `/settings/${id}`),
    onLeave: () => {
      discardForm();
      resetAuthSettings();
    },
  });

  const enabledModuleCount = useMemo(
    () => APP_MODULES.filter((module) => form.enabled_modules?.[module.key] !== false).length,
    [form.enabled_modules],
  );

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const setModuleEnabled = (key, enabled) => {
    if (key === "dashboard") return;
    setForm((current) => {
      const modules = { ...current.enabled_modules, [key]: enabled };
      const next = { ...current, enabled_modules: modules };
      if (!enabled && next.default_landing_page === APP_MODULES.find((module) => module.key === key)?.path) {
        next.default_landing_page = "/";
      }
      return next;
    });
  };

  const handleSave = async ({ currencyConfirmed = false } = {}) => {
    if (saving) return;
    setSaveError("");
    // Only the fields changed on this page are sent, tidied first.
    const changes = Object.fromEntries(Object.entries(formChanges).map(([key, value]) => [key, CLEAN[key] ? CLEAN[key](value) : value]));
    const bankEdits = Object.fromEntries(Object.entries(bankChanges).map(([key, value]) => [key, CLEAN_BANK[key](value)]));
    const invalid = invalidField({ ...changes, ...bankEdits }, form);
    if (invalid) {
      setSaveError(invalid);
      return;
    }
    try {
      new Intl.DateTimeFormat(form.default_language, { timeZone: form.timezone }).format(new Date());
    } catch {
      setSaveError("Check the timezone: enter a valid time zone, such as Asia/Kolkata.");
      return;
    }
    // Changing the currency only relabels amounts, so ask first; and stored base
    // amounts are not converted, so refuse while any exist in the current currency.
    if (!currencyConfirmed && form.default_currency !== (settings.default_currency || "INR")) {
      setSaving(true);
      let blocker = "";
      try {
        blocker = await withTimeout(currencyChangeBlocker(form.default_currency), "The check took too long.", 15000);
      } catch (error) {
        console.error("Currency change check failed:", error);
        blocker = "The invoices, income and projects could not be checked, so the currency was not changed. Please try again.";
      } finally {
        setSaving(false);
      }
      if (blocker) {
        setSaveError(`The default currency cannot change yet. ${blocker}`);
        toast({ title: "The default currency cannot change yet", description: blocker, variant: "destructive" });
        return;
      }
      setConfirmCurrencyOpen(true);
      return;
    }
    setConfirmCurrencyOpen(false);
    setSaving(true);
    const failures = [];
    try {
      if (Object.keys(changes).length) {
        try {
          await saveSettings(changes, { baseline, labels: FIELD_LABELS });
          // Show the tidied values that were saved, such as an upper-case GSTIN.
          setForm((current) => ({ ...current, ...changes }));
        } catch (error) {
          console.error("Workspace settings save failed:", error);
          failures.push(error?.message || "Settings could not be saved. Please try again.");
          // Show the newer values as the baseline; the edits typed here are kept.
          if (error instanceof SaveConflictError) reloadSettings();
        }
      }
      if (Object.keys(bankEdits).length) {
        try {
          const saved = await saveWithoutOverwriting({
            changes: bankEdits,
            baseline: bankBaseline,
            labels: BANK_FORM_LABELS,
            loadStored: async () => (await privateSettingsService.load()).bank,
            save: (edits, stored) => privateSettingsService.save({ ...stored, ...edits }),
          });
          setBank(saved);
          setBankBaseline(saved);
          bankBaselineRef.current = saved;
        } catch (error) {
          console.error("Bank details save failed:", error);
          failures.push(error?.message || "Bank details could not be saved. Please try again.");
          if (error instanceof SaveConflictError) loadBank();
        }
      }
      if (failures.length) setSaveError(failures.join(" "));
      else toast({ title: "Settings saved", description: "Workspace configuration has been updated." });
    } finally {
      setSaving(false);
    }
  };

  const handleLegacyMigration = async () => {
    if (migratingLegacyData) return;
    if (!(await confirmAction({
      title: "Import records from this browser into the database?",
      description: "Existing records are not overwritten. Staff profiles and browser-only file contents are skipped. Keep a separate backup.",
      confirmLabel: "Import records",
    }))) return;
    setMigratingLegacyData(true);
    setMigrationResult("");
    try {
      const result = await migrateLegacyBrowserRecords(user?.id);
      setMigrationResult(
        `Imported ${result.imported} records; left ${result.alreadyPresent} existing records unchanged. ${result.staffSkipped} legacy staff profiles need to be re-invited or reconciled with authenticated accounts. ${result.invalidSkipped} invalid rows were skipped.`
      );
    } catch (migrationError) {
      console.error("Legacy browser-data migration failed:", migrationError);
      setMigrationResult(migrationError.message || "The browser data could not be imported.");
    } finally {
      setMigratingLegacyData(false);
    }
  };

  // Each section, by id. Workspace sections share one form (see handleSave).
  const workspaceStatus = (<>
          {loading && <p className="text-sm text-muted-foreground" role="status">Loading workspace settings…</p>}
          {error && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100" role="alert"><span className="flex items-center gap-2"><AlertCircle className="h-4 w-4" />{error}</span><Button variant="outline" size="sm" onClick={reloadSettings}>Retry</Button></div>}
  </>);
  const SECTION_CONTENT = {
    "profile": () => (
      <>
        <UserSettingsPanel section="profile" />
      </>
    ),
    "security": () => (
      <>
        <UserSettingsPanel section="security" />
      </>
    ),
    "notifications": () => <NotificationSettingsPanel user={user} />,
    "business": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Business details" description="How your agency appears in the app and on documents." icon={Check}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label htmlFor="settings-workspace-name">Workspace name</Label><Input id="settings-workspace-name" value={form.workspace_name} onChange={(event) => update("workspace_name", event.target.value)} maxLength={100} /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-legal-name">Legal name</Label><Input id="settings-legal-name" value={form.legal_name || ""} onChange={(event) => update("legal_name", event.target.value)} maxLength={150} placeholder="As registered, for invoices" /></div>
              <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="settings-address">Address</Label><Textarea id="settings-address" rows={3} value={form.business_address || ""} onChange={(event) => update("business_address", event.target.value)} maxLength={500} /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-gstin">GSTIN</Label><Input id="settings-gstin" value={form.gstin || ""} onChange={(event) => update("gstin", event.target.value)} maxLength={20} placeholder="15 characters" autoCapitalize="characters" /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-trn">UAE TRN</Label><Input id="settings-trn" inputMode="numeric" value={form.uae_trn || ""} onChange={(event) => update("uae_trn", event.target.value)} maxLength={20} placeholder="15 digits" /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-website">Website</Label><Input id="settings-website" type="url" inputMode="url" value={form.website || ""} onChange={(event) => update("website", event.target.value)} maxLength={200} placeholder="agency.com" /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-email">Agency contact email</Label><Input id="settings-email" type="email" value={form.agency_email} onChange={(event) => update("agency_email", event.target.value)} placeholder="hello@example.com" /></div>
              <div className="grid gap-1.5"><Label htmlFor="settings-phone">Agency contact phone</Label><Input id="settings-phone" type="tel" value={form.agency_phone} onChange={(event) => update("agency_phone", event.target.value)} placeholder="+1 555 0100" /></div>
            </div>
            <p className="mt-4 text-xs text-muted-foreground">The legal name (or the workspace name when it is empty), address, contact details, website and tax numbers print on invoices. Empty ones are left out. INR invoices show the GSTIN and AED invoices the TRN.</p>
            <div className="mt-4"><AdminShortcut to="/branding">Open branding & appearance</AdminShortcut></div>
          </SettingsCard>
          <SettingsCard title="Bank details" description="Only admins can see these. INR invoices show the India details and AED invoices the UAE details; other currencies show whichever are filled in." icon={ShieldCheck}>
            {bankStatus.state === "checking" && <p className="text-sm text-muted-foreground" role="status">Checking…</p>}
            {bankStatus.state === "unavailable" && <>
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status">Bank details are not set up yet. Ask whoever manages the app's database to run the latest update; until then they cannot be saved.</p>
              <TechnicalDetails><p>Run supabase/migrations/20270104000000_agency_private_settings.sql. It adds the admin-only agency_private_settings table.</p></TechnicalDetails>
            </>}
            {bankStatus.state === "error" && <>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground" role="status"><span>{bankStatus.message || "Bank details could not be loaded."}</span><Button variant="outline" size="sm" onClick={loadBank}>Retry</Button></div>
              {bankStatus.technical && <TechnicalDetails><p>{bankStatus.technical}</p></TechnicalDetails>}
            </>}
            {bankStatus.state === "ready" && <div className="grid gap-6 lg:grid-cols-2">
              {Object.entries(BANK_FIELDS).map(([region, fields]) => (
                <fieldset key={region} className="min-w-0 space-y-3 rounded-lg border p-4">
                  <legend className="px-1 text-sm font-medium">{region === "india" ? "India (INR invoices)" : "UAE (AED invoices)"}</legend>
                  {fields.map(({ key, label }) => {
                    const formKey = `${region}_${key}`;
                    return (
                      <div key={formKey} className="grid gap-1.5">
                        <Label htmlFor={`bank-${formKey}`}>{label}</Label>
                        <Input
                          id={`bank-${formKey}`}
                          value={bank[formKey]}
                          onChange={(event) => setBank((current) => ({ ...current, [formKey]: event.target.value }))}
                          maxLength={key === "account_name" || key === "bank_name" || key === "branch" ? 120 : 40}
                          autoComplete="off"
                        />
                      </div>
                    );
                  })}
                </fieldset>
              ))}
            </div>}
          </SettingsCard>
          </fieldset>
      </>
    ),
    "region": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Region and currency" description="Language, dates, currency and time zone used across the app." icon={Check}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label>Default language</Label>
                <Select value={form.default_language} onValueChange={(value) => update("default_language", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{LANGUAGES.map((language) => <SelectItem key={language.value} value={language.value}>{language.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Date format</Label>
                <Select value={form.date_format} onValueChange={(value) => update("date_format", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="dd MMM yyyy">15 Oct 2026</SelectItem><SelectItem value="MM/dd/yyyy">10/15/2026</SelectItem><SelectItem value="yyyy-MM-dd">2026-10-15</SelectItem></SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Default currency</Label>
                <Select value={form.default_currency} onValueChange={(value) => update("default_currency", value)}>
                  <SelectTrigger aria-label="Default currency"><SelectValue /></SelectTrigger>
                  <SelectContent>{[...new Set([...CURRENCIES, form.default_currency])].map((currency) => <SelectItem key={currency} value={currency}>{currencyOptionLabel(currency)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Show currency as</Label>
                <Select value={form.currency_display === "code" ? "code" : "symbol"} onValueChange={(value) => update("currency_display", value)}>
                  <SelectTrigger aria-label="Show currency as"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="symbol">Symbol ({currencySymbol(form.default_currency)})</SelectItem>
                    <SelectItem value="code">Code ({form.default_currency})</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  Preview: <span className="font-medium text-foreground" data-testid="currency-preview">{formatCurrency(PREVIEW_AMOUNT, form.default_currency, { display: form.currency_display, locale: form.default_language })}</span>
                </p>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="settings-timezone">Timezone</Label><Input id="settings-timezone" value={form.timezone} onChange={(event) => update("timezone", event.target.value)} placeholder="Asia/Kolkata" /></div>
            </div>
            <p className="mt-4 text-xs text-muted-foreground">Currency and date format apply to shared format helpers throughout the app. Custom branding and colors are managed separately.</p>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "proposal-terms": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Proposal terms" description="Default text for new proposals." icon={Check}>
            <div className="grid gap-1.5">
              <Label htmlFor="settings-proposal-terms">Default proposal terms</Label>
              <Textarea id="settings-proposal-terms" rows={4} maxLength={5000} value={form.proposal_default_terms || ""} onChange={(event) => update("proposal_default_terms", event.target.value)} placeholder="For example: 50% advance, balance before final files. Prices valid for 15 days." />
              <p className="text-xs text-muted-foreground">Fills the Terms section of each new proposal. Existing proposals keep their own terms. Staff can read workspace settings, so keep prices and private notes out of this text.</p>
            </div>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "invoices": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Invoice numbers" description="Invoices are numbered when they are first marked as sent. Drafts show “Draft”." icon={Check}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="settings-invoice-prefix">Invoice number prefix</Label>
                <Input id="settings-invoice-prefix" maxLength={3} value={form.invoice_prefix || ""} onChange={(event) => update("invoice_prefix", event.target.value.toUpperCase())} aria-describedby="settings-invoice-prefix-sample" />
                <p id="settings-invoice-prefix-sample" className="text-xs text-muted-foreground">For example {sampleNumber(PREFIX_PATTERN.test(form.invoice_prefix || "") ? form.invoice_prefix : "INV")}</p>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="settings-proforma-prefix">Proforma number prefix</Label>
                <Input id="settings-proforma-prefix" maxLength={3} value={form.proforma_prefix || ""} onChange={(event) => update("proforma_prefix", event.target.value.toUpperCase())} aria-describedby="settings-proforma-prefix-sample" />
                <p id="settings-proforma-prefix-sample" className="text-xs text-muted-foreground">For example {sampleNumber(PREFIX_PATTERN.test(form.proforma_prefix || "") ? form.proforma_prefix : "PI")}. Proformas have their own series and never count as income.</p>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="settings-payslip-prefix">Payslip number prefix</Label>
                <Input id="settings-payslip-prefix" maxLength={3} value={form.payslip_prefix || ""} onChange={(event) => update("payslip_prefix", event.target.value.toUpperCase())} aria-describedby="settings-payslip-prefix-sample" />
                <p id="settings-payslip-prefix-sample" className="text-xs text-muted-foreground">For example {sampleNumber(PREFIX_PATTERN.test(form.payslip_prefix || "") ? form.payslip_prefix : "PS")}. Payslips are numbered when approved.</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Numbers count up within each financial year (April to March), are never repeated and never longer than 16 characters, so prefixes have at most 3 characters. Changing a prefix starts a new series; existing invoices keep their numbers.</p>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "modules": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Application modules" description={`${enabledModuleCount} of ${APP_MODULES.length} modules enabled. Disabled modules disappear from navigation and their routes redirect to the dashboard.`} icon={Plug}>
            <div className="divide-y divide-border">
              {APP_MODULES.map((module) => (
                <div key={module.key} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <p className="text-sm font-medium">{module.label}</p>
                  <Switch checked={module.key === "dashboard" || form.enabled_modules?.[module.key] !== false} disabled={module.key === "dashboard"} onCheckedChange={(checked) => setModuleEnabled(module.key, checked)} aria-label={`Enable ${module.label} module`} />
                </div>
              ))}
            </div>
            <TechnicalDetails>
              <p>Page addresses: {APP_MODULES.map((module) => `${module.label} ${module.path}`).join(", ")}.</p>
              <p>Module switches control navigation and page access only. Record access is enforced separately by row-level security (RLS) policies in the database.</p>
            </TechnicalDetails>
            <div className="mt-4 grid max-w-sm gap-1.5">
              <Label>Default landing page</Label>
                <Select value={form.default_landing_page} onValueChange={(value) => update("default_landing_page", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {APP_MODULES.filter((module) => module.key === "dashboard" || form.enabled_modules?.[module.key] !== false)
                      .map((module) => <SelectItem key={module.path} value={module.path}>{module.label}</SelectItem>)}
                  </SelectContent>
                </Select>
            </div>
          </SettingsCard>
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">Turning a module off hides it from the menu and closes its pages. It does not change who can see the records themselves.</p>
          </fieldset>
      </>
    ),
    "workflows": () => (
      <>
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Workflow configuration" description="Workflows and their stages." icon={GitBranch}>
            {workflowLoading ? <div className="py-8 text-center text-sm text-muted-foreground" role="status">Loading workflows…</div>
              : workflowError ? <div className="flex items-center justify-between gap-3 text-sm text-rose-700" role="alert"><span>{workflowError}</span><Button variant="outline" size="sm" onClick={loadWorkflows}>Retry</Button></div>
                : workflows.length ? <div className="divide-y divide-border">
                  {workflows.map((workflow) => (
                    <div key={workflow.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{workflow.name}</p><p className="text-xs capitalize text-muted-foreground">{workflow.applies_to_module} · {workflow.stage_count} stages · {workflow.is_active === false ? "Inactive" : "Active"}</p></div>
                      <Button asChild variant="outline" size="sm"><Link to={`/workflows/${workflow.id}`}>Edit stages</Link></Button>
                    </div>
                  ))}
                </div>
                : <p className="py-4 text-sm text-muted-foreground">No workflows configured yet.</p>}
            <div className="mt-4 flex flex-wrap gap-2"><AdminShortcut to="/workflows"><Workflow className="h-4 w-4" />Open workflow manager</AdminShortcut></div>
            <TechnicalDetails><p>Stored as Workflow and WorkflowStage records.</p></TechnicalDetails>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "team-access": () => (
      <>
        {workspaceStatus}
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Role-based access" description="The account system supports administrators, standard users, and invite-only customer accounts." icon={ShieldCheck}>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-4"><div className="mb-2 flex items-center gap-2 font-medium"><KeyRound className="h-4 w-4 text-emerald-700" />Administrator</div><p className="text-sm text-muted-foreground">Manages team invitations, workspace settings, workflows and other admin actions.</p></div>
              <div className="rounded-lg border p-4"><div className="mb-2 flex items-center gap-2 font-medium"><Users className="h-4 w-4 text-emerald-700" />Standard user</div><p className="text-sm text-muted-foreground">Uses assigned work and permitted modules. The app does not currently support custom role definitions or per-module role grants.</p></div>
              <div className="rounded-lg border p-4"><div className="mb-2 flex items-center gap-2 font-medium"><Users className="h-4 w-4 text-emerald-700" />Customer</div><p className="text-sm text-muted-foreground">Uses a separate portal and sees only their own client account.</p></div>
            </div>
            <div className="mt-4">
            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Hide staff names in the customer portal</p>
                <p className="text-xs text-muted-foreground">When enabled, customers see team designations only.</p>
              </div>
              <Switch
                checked={Boolean(form.portal_hide_assignee_names)}
                onCheckedChange={(checked) => update("portal_hide_assignee_names", checked)}
                aria-label="Hide staff names in the customer portal"
              />
            </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2"><AdminShortcut to="/staff">Manage team members</AdminShortcut></div>
            <p className="mt-4 text-xs text-muted-foreground">These limits are checked on the server, not only hidden in the app.</p>
            <TechnicalDetails><p>Admin actions are enforced by server-side role checks. Record access, including the customer limit, is enforced by row-level security (RLS) policies in the database.</p></TechnicalDetails>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "sign-in": () => (
      <>
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Sign-in and account controls" description="Choose how people can sign in and join." icon={Shield}>
            {!isSupabaseConfigured && <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="alert">This copy of the app is not connected to its server, so sign-in settings cannot be loaded or changed.</p>}
            {authError && <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100" role="alert">{authError}</div>}
            {authError && authErrorDetail && <TechnicalDetails><p>{authErrorDetail}</p></TechnicalDetails>}
            {authLoading
              ? <div className="py-8 text-center text-sm text-muted-foreground" role="status">Checking…</div>
              : !authLoaded
                ? <div className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm text-muted-foreground" role="status"><span>The sign-in settings could not be checked, so they are not shown.</span><Button variant="outline" size="sm" onClick={loadAuthSettings}>Retry</Button></div>
                : <div className="divide-y divide-border">
                {[
                  ["google_login_enabled", "Google login", "Allow new sign-ins with Google. Works only if Sign-in providers below shows Google as turned on."],
                  ["email_password_enabled", "Email and password login", "Allow email/password sign-in and registration through this app."],
                  ["email_verification_required", "Require verified email", "Block unverified accounts from application and database access. Recommended: enabled."],
                  ["staff_invitations_enabled", "Staff invitations", "Allow administrators to create or resend staff invitations."],
                ].map(([key, title, description]) => (
                  <div key={key} className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
                    <div><p className="text-sm font-medium">{title}</p><p className="mt-1 max-w-2xl text-xs text-muted-foreground">{description}</p></div>
                    <Switch
                      checked={authSettings[key]}
                      onCheckedChange={(checked) => setAuthSettings((current) => ({ ...current, [key]: checked }))}
                      disabled={!isSupabaseConfigured || authLoading || authSaving}
                      aria-label={title}
                    />
                  </div>
                ))}
              </div>}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="outline" onClick={loadAuthSettings} disabled={authLoading || authSaving} className="gap-2">
                <RefreshCw className={`h-4 w-4 ${authLoading ? "animate-spin" : ""}`} />Test configuration
              </Button>
            </div>
          </SettingsCard>

          <SettingsCard title="Sign-in providers" description="Whether each sign-in method is turned on. No passwords or keys are shown here." icon={Plug}>
            {authLoading ? <p className="text-sm text-muted-foreground" role="status">Checking…</p> : authProviders ? <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-4"><p className="text-sm font-medium">Google provider</p><p className={`mt-1 text-sm ${authProviders.google ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>{authProviders.google ? "Turned on" : "Not turned on"}</p></div>
              <div className="rounded-lg border p-4"><p className="text-sm font-medium">Email provider</p><p className={`mt-1 text-sm ${authProviders.email ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>{authProviders.email ? "Turned on" : "Not turned on"}</p></div>
              <div className="rounded-lg border p-4"><p className="text-sm font-medium">Email confirmation</p><p className="mt-1 text-sm">{authProviders.emailVerificationRequired ? "Required" : "Not required: new accounts are confirmed automatically"}</p></div>
            </div> : <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground" role="status"><span>Could not check the sign-in providers.</span><Button variant="outline" size="sm" onClick={loadAuthSettings}>Retry</Button></div>}
            {authCheckedAt && <p className="mt-3 text-xs text-muted-foreground">Last checked: {authCheckedAt}</p>}
            <TechnicalDetails>
              <p>Switches here are app-level controls, enforced by sign-in checks and database access policies. They do not change Supabase Auth (GoTrue) provider credentials. Provider status is read from Supabase Auth.</p>
              <p><span className="font-medium">Supabase OAuth callback:</span> <code className="break-all">{import.meta.env.VITE_SUPABASE_URL ? `${import.meta.env.VITE_SUPABASE_URL.replace(/\/$/, "")}/auth/v1/callback` : "Set VITE_SUPABASE_URL to show the callback URL."}</code></p>
              <p><span className="font-medium">Application redirect:</span> <code>{typeof window !== "undefined" ? window.location.origin : ""}/invite/accept</code> and <code>{typeof window !== "undefined" ? window.location.origin : ""}/reset-password</code></p>
              <p><span className="font-medium">Development login bypass:</span> {isDevelopmentAuthBypass ? "Enabled for this local development session only (read-only)." : "Disabled."} Production builds reject the bypass.</p>
              <p>Changing the Google app switch does not disable or delete the provider in Supabase GoTrue. Provider credentials, site URL, SMTP delivery, and allowed redirects must be configured in Supabase Dashboard. <a className="inline-flex items-center gap-1 text-primary underline" href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Open Supabase Dashboard <ExternalLink className="h-3 w-3" /></a></p>
              <p>Setup and deployment steps are in the project README. Bypass status is display-only.</p>
            </TechnicalDetails>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "email-sender": () => (
      <>
        <EmailSettingsPanel section="sender" />
      </>
    ),
    "email-templates": () => (
      <>
        <EmailSettingsPanel section="templates" />
      </>
    ),
    "email-activity": () => (
      <>
        <EmailSettingsPanel section="activity" />
      </>
    ),
    "integrations": () => (
      <>
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Connected services" description="What this app is connected to, and whether it is working." icon={Plug}>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div><p className="font-medium">Email sending</p><p className="text-sm text-muted-foreground">Staff and customer invitations, welcome emails and test emails.</p></div>
                <EmailStatusBadge status={emailStatus} onRetry={loadEmailStatus} />
              </div>
              {emailStatus.state === "issues" && emailStatus.issues.length > 0 && (
                <p className="-mt-1 px-1 text-sm text-amber-800 dark:text-amber-200">Needs attention: {emailStatus.issues.join("; ")}.</p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div><p className="font-medium">File storage</p><p className="text-sm text-muted-foreground">Task, content and branding files you upload.</p></div>
                <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Built in</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div><p className="font-medium">Online invoice payments</p><p className="text-sm text-muted-foreground">Customers can pay invoices by card through Stripe, once it has been set up. This page cannot check it.</p></div>
                <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">Not checked here</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div><p className="font-medium">Social publishing and outgoing webhooks</p><p className="text-sm text-muted-foreground">Posting to social networks and sending updates to other apps are not part of this app yet.</p></div>
                <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">Not available</span>
              </div>
            </div>
            <div className="mt-4"><AdminShortcut to="/settings/email-sender">Open email sender settings</AdminShortcut></div>
            <p className="mt-4 text-xs text-muted-foreground">No passwords or keys are entered on this page.</p>
            <TechnicalDetails>
              <p>Email is sent through Resend by the manage-email-settings Edge Function; its status comes from that function's check.</p>
              {emailStatus.state === "unknown" && (emailStatus.technical || emailStatus.error) && <p>Last email check failed: {emailStatus.technical || emailStatus.error}</p>}
              <p>New uploads are private, in the agency-files Storage bucket; branding images are in the public agency-branding bucket. See Settings › Files.</p>
              <p>Invoice payments use the create-checkout-session and stripe-webhook Edge Functions, with keys kept as Edge Function secrets.</p>
            </TechnicalDetails>
          </SettingsCard>
          <SettingsCard title="Notifications" description="Which emails the app sends." icon={AlertCircle}>
            <p className="text-sm text-muted-foreground">Emails are sent for staff and customer invitations, staff welcome messages and test emails. Emails about task assignments, due dates, approvals and client feedback are not sent yet.</p>
          </SettingsCard>
          </fieldset>
      </>
    ),
    "files": () => (
      <SettingsCard title="Files" description="Where uploaded files are kept, and who can open them." icon={FolderLock}>
        <FileMigrationPanel />
        <TechnicalDetails>
          <p>Private files are in the agency-files Storage bucket, under &lt;record type&gt;/&lt;record id&gt;/&lt;uploader&gt;/, and open through signed links (1 hour on screen, 10 minutes when opened). Branding images are in the public agency-branding bucket. The old agency-assets bucket stays public until its closing migration runs; originals are never deleted. Storage rules: {"20270111000000_private_files.sql"}.</p>
        </TechnicalDetails>
      </SettingsCard>
    ),
    "backup": () => (
      <SettingsCard title="Backup" description="Download every record, and the stored files, to keep somewhere safe." icon={ShieldCheck}>
        <BackupPanel />
      </SettingsCard>
    ),
    "import": () => (
      <>
          <fieldset disabled={isPreview} className="min-w-0 space-y-4 border-0 p-0">
          <SettingsCard title="Import legacy browser records" description="Safely copy records from this browser's former local data store. Existing server records are never overwritten." icon={AlertCircle}>
            <p className="text-sm text-muted-foreground">Staff accounts must be recreated or reconciled through invitations. Browser-only attachment data is not copied by this record importer. The old local data remains untouched after import.</p>
            {migrationResult && <p className="mt-3 rounded-lg border bg-muted/40 p-3 text-sm" role="status">{migrationResult}</p>}
            <Button className="mt-4" variant="outline" onClick={handleLegacyMigration} disabled={isPreview || migratingLegacyData}>{migratingLegacyData ? "Importing…" : "Import browser records"}</Button>
          </SettingsCard>
          </fieldset>
      </>
    ),
  };

  if (user && section.redirect) return <Navigate to={`/settings/${section.id}`} replace />;

  if (!user) {
    return <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100" role="alert">Sign in to manage your user settings.</div>;
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={isAdminUser ? "Settings & Controls" : "User Settings"}
        description={isAdminUser ? "Manage your account and organization-wide configuration." : "Manage your own profile, sign-in, and security settings."}
        action={null}
      />

      {isPreview && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status">
          Development preview: organization settings require an administrator, and User Settings require a real signed-in account. This preview identity is not an account; backend permissions remain unchanged.
        </div>
      )}

      <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-6">
        <SettingsNav groups={groups} current={section.id} onChoose={goTo} />
        <div className="min-w-0 space-y-4" role="region" aria-label={currentMeta?.label}>
          {SECTION_CONTENT[section.id]?.()}
          {WORKSPACE_FORM_SECTIONS.includes(section.id) && (
            <UnsavedChangesBar dirty={formDirty && !loading} saving={saving} error={saveError} onSave={() => handleSave()} onDiscard={discardForm} />
          )}
          {section.id === "sign-in" && (
            <UnsavedChangesBar dirty={authDirty} saving={authSaving} error={authSaveError} onSave={saveAuthSettings} onDiscard={resetAuthSettings} />
          )}
        </div>
      </div>
      <Dialog open={confirmCurrencyOpen} onOpenChange={(open) => { if (!saving) setConfirmCurrencyOpen(open); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Change the default currency to {form.default_currency}?</DialogTitle>
            <DialogDescription>This changes the symbol only. Existing amounts are not converted.</DialogDescription>
            <p className="text-sm text-muted-foreground">Stored exchange rates and base amounts are not converted either. Records in other currencies will need new rates before they count in totals.</p>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {formatCurrency(PREVIEW_AMOUNT, settings.default_currency || "INR", { display: form.currency_display, locale: form.default_language })}
            {" will show as "}
            {formatCurrency(PREVIEW_AMOUNT, form.default_currency, { display: form.currency_display, locale: form.default_language })}.
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmCurrencyOpen(false)}>Cancel</Button>
            <Button type="button" onClick={() => handleSave({ currencyConfirmed: true })} disabled={saving}>Change currency and save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
