import React, { useMemo, useState } from "react";
import { format } from "date-fns";
import { Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { CONTENT_FORMATS, PLATFORM_MAP } from "./platforms";
import {
  addDaysISO,
  buildGenerationPreview,
  countDeliverables,
  defaultFormatFor,
  missingByPlatform,
  monthBounds,
  rowToPost,
} from "@/lib/contentPlanning";

const NO_SELECTION = "__none__";
const WEEKDAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
];

const labelFor = (platform) => PLATFORM_MAP[platform]?.label || platform;

function PersonSelect({ id, label, value, onChange, users }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value || NO_SELECTION} onValueChange={(next) => onChange(next === NO_SELECTION ? "" : next)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_SELECTION}>Unassigned</SelectItem>
          {users.map((member) => <SelectItem key={member.id} value={member.id}>{member.full_name || member.email}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export default function GeneratePostsDialog({
  open,
  onOpenChange,
  client,
  year,
  month,
  platformTargets,
  importantDates = [],
  users = [],
  defaultTimezone,
  currentUserId,
  loadExistingPosts,
  onCreate,
}) {
  const { toast } = useToast();
  const today = format(new Date(), "yyyy-MM-dd");
  const { start: monthStart, end: monthEnd } = monthBounds(year, month);
  const tomorrow = addDaysISO(today, 1);
  const minDate = tomorrow > monthStart ? tomorrow : monthStart;
  const platforms = Object.keys(platformTargets);

  const [options, setOptions] = useState({
    weekdays: [1, 3, 5],
    time: "10:00",
    copywriter: "",
    designer: "",
    accountManager: client?.account_manager_id || "",
    creativeDaysBefore: "5",
    approvalDaysBefore: "2",
  });
  const [rows, setRows] = useState(null);
  const [baseline, setBaseline] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState(false);

  const setOption = (key, value) => setOptions((current) => ({ ...current, [key]: value }));
  const toggleWeekday = (day) => setOptions((current) => ({
    ...current,
    weekdays: current.weekdays.includes(day) ? current.weekdays.filter((item) => item !== day) : [...current.weekdays, day],
  }));
  const setRow = (key, field, value) => setRows((current) => current.map((row) => (row.key === key ? { ...row, [field]: value } : row)));

  const importantByDate = useMemo(
    () => Object.fromEntries(importantDates.map((item) => [item.date, item.name])),
    [importantDates],
  );
  const suggestions = useMemo(() => {
    if (!rows) return [];
    const used = new Set(rows.map((row) => row.publish_date));
    return importantDates.filter((item) => item.date >= minDate && item.date <= monthEnd && !used.has(item.date));
  }, [rows, importantDates, minDate, monthEnd]);

  const readDays = () => {
    const creative = Number(options.creativeDaysBefore);
    const approval = Number(options.approvalDaysBefore);
    if (![creative, approval].every((value) => Number.isInteger(value) && value >= 0 && value <= 60)) {
      throw new Error("Deadline days must be whole numbers between 0 and 60.");
    }
    if (approval > creative) {
      throw new Error("The approval deadline must not come before the creative deadline, so use fewer approval days than creative days.");
    }
    return { creative, approval };
  };

  const buildPreview = async () => {
    if (!options.weekdays.length) {
      setPreviewError("Choose at least one posting weekday.");
      return;
    }
    try {
      readDays();
    } catch (error) {
      setPreviewError(error.message);
      return;
    }
    setBusy(true);
    setPreviewError("");
    try {
      const existing = await loadExistingPosts();
      const preview = buildGenerationPreview({
        year,
        month,
        platformTargets,
        existingPosts: existing,
        weekdays: options.weekdays,
        today,
        platformLabels: Object.fromEntries(platforms.map((platform) => [platform, labelFor(platform)])),
        importantDates,
      });
      setBaseline({ existing, missing: preview.missing });
      setRows(preview.rows);
      setPreviewError(preview.error);
    } catch (error) {
      console.error("Post preview failed:", error);
      setPreviewError(error.message || "Could not load this month's posts.");
    } finally {
      setBusy(false);
    }
  };

  const addSuggestedRow = (item) => {
    const platform = platforms[0];
    setRows((current) => [...current, {
      key: `suggested-${item.date}-${current.length}`,
      publish_date: item.date,
      platform,
      content_format: defaultFormatFor(platform),
      title: `${item.name} – ${labelFor(platform)}`,
      important_date: item.name,
    }]);
  };

  const save = async () => {
    if (!rows?.length || busy) return;
    const invalid = rows.find((row) => !row.title.trim() || !row.publish_date || row.publish_date < minDate || row.publish_date > monthEnd);
    if (invalid) {
      toast({ title: "Check the preview", description: "Every post needs a title and a future date inside this month.", variant: "destructive" });
      return;
    }
    let days;
    try {
      days = readDays();
    } catch (error) {
      toast({ title: "Check the deadlines", description: error.message, variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      // Re-count right before saving so a second run, or someone else's run, never doubles up.
      const latest = await loadExistingPosts();
      const nowMissing = missingByPlatform(platformTargets, latest);
      const changed = latest.length !== baseline.existing.length
        || platforms.some((platform) => (nowMissing[platform] || 0) !== (baseline.missing[platform] || 0));
      if (changed) {
        setRows(null);
        setBaseline(null);
        setPreviewError("Posts for this month changed since the preview was built. Build the preview again.");
        return;
      }
      const batchId = crypto.randomUUID();
      const batchCreatedAt = new Date().toISOString();
      const payloads = rows.map((row) => rowToPost(row, {
        clientId: client.id,
        time: options.time,
        timezone: defaultTimezone,
        creativeDaysBefore: days.creative,
        approvalDaysBefore: days.approval,
        copywriter: options.copywriter,
        designer: options.designer,
        accountManager: options.accountManager,
        batchId,
        batchCreatedAt,
        today,
        createdBy: currentUserId,
      }));
      await onCreate(payloads, batchId);
      onOpenChange(false);
    } catch (error) {
      console.error("Generate posts failed:", error);
      toast({ title: "Could not create all posts", description: `${error.message || "Please try again."} Posts already created stay in the batch and can be undone.`, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const existingCounts = baseline ? countDeliverables(baseline.existing).byPlatform : {};

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Generate posts · {client?.company_name}</DialogTitle>
          <DialogDescription>
            Creates the posts still missing from this month&apos;s platform targets as &quot;planned&quot;. Nothing is saved until you confirm the preview.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-1">
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Posting days</legend>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day) => (
                <Button
                  key={day.value}
                  type="button"
                  size="sm"
                  variant={options.weekdays.includes(day.value) ? "default" : "outline"}
                  aria-pressed={options.weekdays.includes(day.value)}
                  onClick={() => toggleWeekday(day.value)}
                >
                  {day.label}
                </Button>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5"><Label htmlFor="gen-time">Default time</Label><Input id="gen-time" type="time" value={options.time} onChange={(event) => setOption("time", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="gen-creative">Creative deadline (days before)</Label><Input id="gen-creative" type="number" min="0" max="60" step="1" value={options.creativeDaysBefore} onChange={(event) => setOption("creativeDaysBefore", event.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="gen-approval">Approval deadline (days before)</Label><Input id="gen-approval" type="number" min="0" max="60" step="1" value={options.approvalDaysBefore} onChange={(event) => setOption("approvalDaysBefore", event.target.value)} /></div>
            <PersonSelect id="gen-copywriter" label="Copywriter" value={options.copywriter} onChange={(value) => setOption("copywriter", value)} users={users} />
            <PersonSelect id="gen-designer" label="Designer" value={options.designer} onChange={(value) => setOption("designer", value)} users={users} />
            <PersonSelect id="gen-manager" label="Account manager" value={options.accountManager} onChange={(value) => setOption("accountManager", value)} users={users} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" onClick={buildPreview} disabled={busy}>{rows ? "Rebuild preview" : "Build preview"}</Button>
            <span className="text-xs text-muted-foreground">Dates start {minDate}. Past dates are never used.</span>
          </div>

          {previewError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">{previewError}</p>}

          {baseline && (
            <div className="flex flex-wrap gap-1.5 text-xs" aria-label="Already planned">
              {platforms.map((platform) => (
                <span key={platform} className="rounded-full border border-border px-2 py-0.5">
                  {labelFor(platform)}: {existingCounts[platform] || 0}/{platformTargets[platform]} planned
                  {baseline.missing[platform] ? ` · ${baseline.missing[platform]} to create` : " · done"}
                </span>
              ))}
            </div>
          )}

          {rows && rows.length === 0 && !previewError && (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100">
              Every platform target already has its posts. Nothing to create.
            </p>
          )}

          {rows && rows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[780px] text-sm">
                <thead className="bg-muted/50 text-left text-xs">
                  <tr><th className="px-2 py-2">Date</th><th className="px-2 py-2">Platform</th><th className="px-2 py-2">Format</th><th className="px-2 py-2">Title</th><th className="px-2 py-2"><span className="sr-only">Remove</span></th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => (
                    <tr key={row.key}>
                      <td className="px-2 py-1.5">
                        <Input aria-label="Publish date" type="date" min={minDate} max={monthEnd} value={row.publish_date} onChange={(event) => setRow(row.key, "publish_date", event.target.value)} className="h-8 w-[150px]" />
                        {importantByDate[row.publish_date] && <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">★ {importantByDate[row.publish_date]}</span>}
                      </td>
                      <td className="px-2 py-1.5">
                        <Select value={row.platform} onValueChange={(value) => setRow(row.key, "platform", value)}>
                          <SelectTrigger aria-label="Platform" className="h-8 w-[170px]"><SelectValue /></SelectTrigger>
                          <SelectContent>{platforms.map((platform) => <SelectItem key={platform} value={platform}>{labelFor(platform)}</SelectItem>)}</SelectContent>
                        </Select>
                      </td>
                      <td className="px-2 py-1.5">
                        <Select value={row.content_format} onValueChange={(value) => setRow(row.key, "content_format", value)}>
                          <SelectTrigger aria-label="Format" className="h-8 w-[140px]"><SelectValue /></SelectTrigger>
                          <SelectContent>{CONTENT_FORMATS.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent>
                        </Select>
                      </td>
                      <td className="px-2 py-1.5"><Input aria-label="Title" value={row.title} onChange={(event) => setRow(row.key, "title", event.target.value)} className="h-8 min-w-[240px]" /></td>
                      <td className="px-2 py-1.5">
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${row.title}`} onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}><Trash2 className="h-4 w-4" /></Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {suggestions.length > 0 && (
            <div className="grid gap-1.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/20">
              <p className="font-medium">Important dates with no post yet</p>
              {suggestions.map((item) => (
                <div key={`${item.date}-${item.name}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{item.date} · {item.name}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => addSuggestedRow(item)}>Add a post on this date</Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={save} disabled={busy || !rows?.length}>
            {busy ? "Working…" : rows?.length ? `Create ${rows.length} post${rows.length === 1 ? "" : "s"}` : "Create posts"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
