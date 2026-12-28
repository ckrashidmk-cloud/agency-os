import React, { useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PLATFORMS } from "./platforms";
import { useToast } from "@/components/ui/use-toast";
import { Copy, Plus, Sparkles, Trash2, Undo2 } from "lucide-react";
import { fixedHolidaysForMonth, monthBounds, readImportantDates } from "@/lib/contentPlanning";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const parseObject = (value) => {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

function parseAssignedTeam(value, users) {
  try {
    const parsed = JSON.parse(value || "[]");
    if (Array.isArray(parsed)) return parsed.filter((id) => users.some((user) => user.id === id));
  } catch {
    const names = (value || "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
    return users.filter((user) => names.includes((user.full_name || "").toLowerCase()) || names.includes((user.email || "").toLowerCase())).map((user) => user.id);
  }
  return [];
}

function parseStringArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    if (Array.isArray(parsed)) return parsed.filter((item) => typeof item === "string");
  } catch {
    return (value || "").split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

export default function MonthlyPlanDialog({
  open,
  onOpenChange,
  client,
  clients = [],
  allowClientSelection = false,
  users = [],
  campaigns = [],
  monthDate,
  plan,
  templates = [],
  onSave,
  onLoadPreviousPlan,
  onGenerate,
  getUndoableBatch,
  onUndoBatch,
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({});
  const [selectedClientId, setSelectedClientId] = useState("");
  const [targetsHint, setTargetsHint] = useState("");
  const planYear = monthDate.getFullYear();
  const planMonth = monthDate.getMonth() + 1;
  const { start: monthStart, end: monthEnd } = monthBounds(planYear, planMonth);
  const activeClient = clients.find((item) => item.id === selectedClientId) || client;
  const undoableBatch = getUndoableBatch?.(activeClient?.id) || null;
  const clientCampaigns = campaigns.filter((campaign) => campaign.client_id === activeClient?.id);
  const availablePlatforms = Array.isArray(activeClient?.supported_platforms) && activeClient.supported_platforms.length
    ? PLATFORMS.filter((platform) => activeClient.supported_platforms.includes(platform.value))
    : PLATFORMS;

  // Filled when it opens, another plan or client is chosen, or the team list first
  // arrives (it names the assigned team); never while typing.
  useFillOnOpen(open, [plan?.id || "", client?.id || "", users.length > 0], () => {
    setSelectedClientId(plan?.client_id || client?.id || "");
    setTargetsHint("");
    const importantDates = readImportantDates(plan);
    setForm({
      content_target: String(plan?.content_target ?? client?.monthly_content_target ?? 0),
      platform_targets: parseObject(plan?.platform_targets_json),
      formats: plan?.formats_json || "",
      weekly_distribution: plan?.weekly_distribution_json || "",
      important_dates: importantDates.legacyText,
      important_dates_list: importantDates.list.map((item) => ({ date: item.date, name: item.name })),
      creative_deadline: plan?.creative_deadline || "",
      approval_deadline: plan?.approval_deadline || "",
      assigned_team: parseAssignedTeam(plan?.assigned_team_json, users),
      campaign_ids: parseStringArray(plan?.campaign_ids_json),
      notes: plan?.notes || "",
      status: plan?.status || "planning",
      template_name: "",
    });
  });

  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const changeClient = (value) => {
    const nextClient = clients.find((item) => item.id === value);
    setSelectedClientId(value);
    setForm((current) => ({
      ...current,
      content_target: String(nextClient?.monthly_content_target ?? 0),
      platform_targets: {},
      campaign_ids: [],
    }));
  };
  const toggleTeamMember = (userId) => setForm((current) => ({
    ...current,
    assigned_team: current.assigned_team.includes(userId)
      ? current.assigned_team.filter((id) => id !== userId)
      : [...current.assigned_team, userId],
  }));
  const toggleCampaign = (campaignId) => setForm((current) => ({
    ...current,
    campaign_ids: current.campaign_ids.includes(campaignId)
      ? current.campaign_ids.filter((id) => id !== campaignId)
      : [...current.campaign_ids, campaignId],
  }));
  const setTarget = (platform, value) => setForm((current) => ({
    ...current,
    platform_targets: { ...current.platform_targets, [platform]: value },
  }));

  const loadTemplate = (templateId) => {
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    setForm((current) => ({
      ...current,
      content_target: String(template.content_target ?? 0),
      platform_targets: parseObject(template.platform_targets_json),
      formats: template.formats_json || "",
      weekly_distribution: template.weekly_distribution_json || "",
      important_dates: readImportantDates(template).legacyText,
      important_dates_list: [],
      creative_deadline: "",
      approval_deadline: "",
      assigned_team: parseAssignedTeam(template.assigned_team_json, users),
      campaign_ids: [],
      notes: template.notes || "",
      status: "planning",
    }));
  };

  const setImportantDate = (index, field, value) => setForm((current) => ({
    ...current,
    important_dates_list: current.important_dates_list.map((item, itemIndex) => (itemIndex === index ? { ...item, [field]: value } : item)),
  }));
  const addImportantDate = () => setForm((current) => ({
    ...current,
    important_dates_list: [...current.important_dates_list, { date: "", name: "" }],
  }));
  const removeImportantDate = (index) => setForm((current) => ({
    ...current,
    important_dates_list: current.important_dates_list.filter((_, itemIndex) => itemIndex !== index),
  }));
  const addFixedHolidays = () => setForm((current) => {
    const existing = new Set(current.important_dates_list.map((item) => `${item.date}|${item.name}`));
    const additions = fixedHolidaysForMonth(planYear, planMonth)
      .filter((item) => !existing.has(`${item.date}|${item.name}`))
      .map((item) => ({ date: item.date, name: item.name }));
    if (!additions.length) {
      toast({ title: "No fixed national holidays this month", description: "Add festivals such as Onam, Vishu, Eid or Diwali with their date yourself." });
    }
    return { ...current, important_dates_list: [...current.important_dates_list, ...additions] };
  });

  const copyPreviousPlan = async () => {
    if (!activeClient?.id || !onLoadPreviousPlan) return;
    try {
      const previous = await onLoadPreviousPlan(activeClient.id);
      if (!previous) {
        toast({ title: "No plan last month", description: `${activeClient.company_name} has no monthly plan for the previous month.` });
        return;
      }
      setForm((current) => ({
        ...current,
        content_target: String(previous.content_target ?? current.content_target),
        platform_targets: parseObject(previous.platform_targets_json),
        formats: previous.formats_json || "",
        weekly_distribution: previous.weekly_distribution_json || "",
        assigned_team: parseAssignedTeam(previous.assigned_team_json, users),
        notes: previous.notes || "",
        status: "planning",
      }));
      toast({ title: "Copied last month's plan", description: "Targets, formats, team and notes were copied. Deadlines, campaigns and important dates were not. Review, then save." });
    } catch (error) {
      console.error("Previous plan load failed:", error);
      toast({ title: "Could not load last month's plan", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  const handleSave = async (asTemplate = false, { keepOpen = false } = {}) => {
    if (!activeClient?.id || saving) return null;
    const target = Number(form.content_target);
    if (!Number.isInteger(target) || target < 0) {
      toast({ title: "Invalid content target", description: "Enter a non-negative whole-number target.", variant: "destructive" });
      return null;
    }
    const platformTargets = {};
    for (const [platform, value] of Object.entries(form.platform_targets || {})) {
      if (value === "") continue;
      const count = Number(value);
      if (!Number.isInteger(count) || count < 0) {
        toast({ title: "Invalid platform target", description: "Platform targets must be non-negative whole numbers.", variant: "destructive" });
        return null;
      }
      platformTargets[platform] = count;
    }
    const importantDatesList = [];
    for (const item of form.important_dates_list || []) {
      const name = item.name.trim();
      if (!item.date && !name) continue;
      if (!item.date || !name || (!asTemplate && (item.date < monthStart || item.date > monthEnd))) {
        toast({ title: "Check the important dates", description: "Each important date needs a date inside this month and a name.", variant: "destructive" });
        return null;
      }
      importantDatesList.push({ date: item.date, name });
    }
    importantDatesList.sort((a, b) => a.date.localeCompare(b.date));
    if (form.creative_deadline && form.approval_deadline && form.approval_deadline < form.creative_deadline) {
      toast({ title: "Check the deadlines", description: "The approval deadline cannot be earlier than the creative deadline.", variant: "destructive" });
      return null;
    }
    setSaving(true);
    try {
      const data = {
        client_id: activeClient.id,
        month: monthDate.getMonth() + 1,
        year: monthDate.getFullYear(),
        content_target: target,
        platform_targets_json: JSON.stringify(platformTargets),
        formats_json: form.formats,
        weekly_distribution_json: form.weekly_distribution,
        important_dates_json: form.important_dates,
        important_dates_list: asTemplate ? [] : importantDatesList,
        creative_deadline: form.creative_deadline || undefined,
        approval_deadline: form.approval_deadline || undefined,
        assigned_team_json: JSON.stringify(form.assigned_team),
        campaign_ids_json: JSON.stringify(form.campaign_ids),
        notes: form.notes,
        status: form.status,
        is_template: asTemplate,
        template_name: asTemplate ? form.template_name.trim() : "",
      };
      await onSave(data, asTemplate);
      if (asTemplate) toast({ title: "Template saved", description: "This plan is available to reuse in other months." });
      else if (!keepOpen) onOpenChange(false);
      return { platformTargets, importantDatesList };
    } catch (error) {
      console.error("Monthly plan save failed:", error);
      toast({ title: "Could not save monthly plan", description: error.message || "Please try again.", variant: "destructive" });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleGenerate = async () => {
    const hasTargets = Object.values(form.platform_targets || {}).some((value) => Number(value) > 0);
    if (!hasTargets) {
      setTargetsHint("Split the content target by platform first: enter how many posts each platform needs under \u201cDeliverables by platform\u201d.");
      document.getElementById("deliverables-by-platform")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setTargetsHint("");
    const saved = await handleSave(false, { keepOpen: true });
    if (!saved) return;
    const targets = Object.fromEntries(Object.entries(saved.platformTargets).filter(([, count]) => count > 0));
    onGenerate?.({ client: activeClient, platformTargets: targets, importantDates: saved.importantDatesList });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Monthly Plan{activeClient?.company_name ? ` · ${activeClient.company_name}` : ""} · {monthDate.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-5 py-2">
          {allowClientSelection && (
            <div className="grid gap-1.5">
              <Label>Client *</Label>
              <Select value={selectedClientId || "__none__"} onValueChange={(value) => changeClient(value === "__none__" ? "" : value)}>
                <SelectTrigger><SelectValue placeholder="Select a client" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select a client</SelectItem>
                  {clients.map((item) => <SelectItem key={item.id} value={item.id}>{item.company_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {onLoadPreviousPlan && activeClient?.id && (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={copyPreviousPlan} disabled={saving}><Copy className="mr-2 h-4 w-4" />Copy last month&apos;s plan</Button>
            </div>
          )}
          {templates.length > 0 && (
            <div className="grid gap-1.5">
              <Label htmlFor="monthly-plan-template">Reuse a template</Label>
              <Select onValueChange={loadTemplate}>
                <SelectTrigger id="monthly-plan-template"><SelectValue placeholder="Choose a saved template" /></SelectTrigger>
                <SelectContent>
                  {templates.map((template) => <SelectItem key={template.id} value={template.id}>{template.template_name || template.client_name || "Monthly plan template"}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid gap-1.5 sm:max-w-xs">
            <Label htmlFor="monthly-content-target">Monthly content target</Label>
            <Input id="monthly-content-target" type="number" min="0" step="1" value={form.content_target ?? ""} onChange={(event) => set("content_target", event.target.value)} />
          </div>
          <section id="deliverables-by-platform" className="grid gap-3">
            <h3 className="text-sm font-semibold text-foreground">Deliverables by platform</h3>
            {targetsHint && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">{targetsHint}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              {availablePlatforms.map((platform) => (
                <div key={platform.value} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                  <Label htmlFor={`target-${platform.value}`} className="font-normal">{platform.label}</Label>
                  <Input
                    id={`target-${platform.value}`}
                    className="w-20"
                    type="number"
                    min="0"
                    step="1"
                    value={form.platform_targets?.[platform.value] ?? ""}
                    onChange={(event) => setTarget(platform.value, event.target.value)}
                  />
                </div>
              ))}
            </div>
          </section>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label>Formats and quantities</Label><Textarea value={form.formats || ""} onChange={(event) => set("formats", event.target.value)} placeholder={"Reels: 4\nCarousel: 3\nStories: 8"} rows={4} /></div>
            <div className="grid gap-1.5"><Label>Weekly distribution</Label><Textarea value={form.weekly_distribution || ""} onChange={(event) => set("weekly_distribution", event.target.value)} placeholder={"Week 1: 3 posts\nWeek 2: 2 posts"} rows={4} /></div>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">Associated campaigns</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {clientCampaigns.map((campaign) => (
                  <label key={campaign.id} className="inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" className="accent-emerald-600" checked={form.campaign_ids?.includes(campaign.id) || false} onChange={() => toggleCampaign(campaign.id)} />
                    {campaign.name}
                  </label>
                ))}
                {!clientCampaigns.length && <span className="text-xs text-muted-foreground">No campaigns are available for this client.</span>}
              </div>
            </fieldset>
          </div>
          <section className="grid gap-2" aria-labelledby="important-dates-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="important-dates-heading" className="text-sm font-semibold text-foreground">Important dates and holidays</h3>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={addFixedHolidays}>Add national holidays</Button>
                <Button type="button" size="sm" variant="outline" onClick={addImportantDate}><Plus className="mr-1 h-4 w-4" />Add date</Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Fixed national holidays can be added automatically. Enter moving festivals (Onam, Vishu, Eid, Diwali and others) with their date yourself.</p>
            {(form.important_dates_list || []).map((item, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input aria-label="Important date" type="date" min={monthStart} max={monthEnd} value={item.date} onChange={(event) => setImportantDate(index, "date", event.target.value)} className="w-[160px]" />
                <Input aria-label="Name" value={item.name} onChange={(event) => setImportantDate(index, "name", event.target.value)} placeholder="e.g. Onam" />
                <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${item.name || "date"}`} onClick={() => removeImportantDate(index)}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
            {form.important_dates && (
              <div className="rounded-lg border border-dashed border-border p-2 text-xs">
                <p className="mb-1 font-medium text-muted-foreground">Earlier notes (kept as written)</p>
                <p className="whitespace-pre-wrap text-foreground">{form.important_dates}</p>
              </div>
            )}
          </section>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label>Creative deadline</Label><Input type="date" value={form.creative_deadline || ""} onChange={(event) => set("creative_deadline", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label>Approval deadline</Label><Input type="date" value={form.approval_deadline || ""} onChange={(event) => set("approval_deadline", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label>Plan status</Label>
              <Select value={form.status} onValueChange={(value) => set("status", value)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="planning">Planning</SelectItem>
                  <SelectItem value="in_progress">In progress</SelectItem>
                  <SelectItem value="ready">Ready</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Assigned team</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {users.map((member) => (
                <label key={member.id} className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" className="accent-emerald-600" checked={form.assigned_team?.includes(member.id) || false} onChange={() => toggleTeamMember(member.id)} />
                  {member.full_name || member.email}
                </label>
              ))}
              {!users.length && <span className="text-xs text-muted-foreground">No team members available.</span>}
            </div>
          </fieldset>
          <div className="grid gap-1.5"><Label>Internal planning notes</Label><Textarea value={form.notes || ""} onChange={(event) => set("notes", event.target.value)} rows={3} /></div>
          <div className="grid gap-1.5 sm:max-w-sm"><Label htmlFor="monthly-template-name">Save as reusable template (optional)</Label><Input id="monthly-template-name" value={form.template_name || ""} onChange={(event) => set("template_name", event.target.value)} placeholder="e.g. Standard monthly plan" /></div>
        </div>
        {(onGenerate || undoableBatch) && activeClient?.id && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900 dark:bg-emerald-950/20">
            {onGenerate && <Button type="button" onClick={handleGenerate} disabled={saving}><Sparkles className="mr-2 h-4 w-4" />Generate posts</Button>}
            <span className="text-xs text-muted-foreground">Saves this plan, then previews the missing posts before creating anything.</span>
            {undoableBatch?.count > 0 && onUndoBatch && (
              <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => onUndoBatch(undoableBatch.batchId)} disabled={saving}>
                <Undo2 className="mr-2 h-4 w-4" />Undo last generated batch ({undoableBatch.count} untouched)
              </Button>
            )}
          </div>
        )}
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={() => handleSave(true)} disabled={saving || !form.template_name?.trim()}>Save Template</Button>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button onClick={() => handleSave(false)} disabled={saving || !activeClient?.id}>{saving ? "Saving…" : "Save Monthly Plan"}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
