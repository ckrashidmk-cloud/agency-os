import React, { useEffect, useMemo, useRef, useState } from "react";
import { confirmAction } from "@/components/ConfirmDialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CONTENT_FORMATS, PLATFORMS } from "./platforms";
import { useToast } from "@/components/ui/use-toast";
import { Copy, Trash2, Upload } from "lucide-react";
import { ClientDecisionNote } from "./ClientDecision";
import {
  canDeleteMedia,
  canReopen,
  isContentLocked,
  isMediaLocked,
  isPublished,
  lockedMessage,
  movableStages,
  needsClientResend,
  postReadinessProblem,
  postStage,
  STAFF_STAGES,
} from "@/lib/postRules";
import { todayISO } from "@/lib/format";
import { StoredImage, StoredVideo } from "@/components/StoredFile";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { copyText, postApprovalWhatsappText } from "@/lib/clientRequests";

const NO_SELECTION = "__none__";
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const DEFAULT_POST_STAGES = ["planned", "writing", "design", "internal_review", "client_approval", "approved", "scheduled", "published", "revisions", "rejected", "failed"];


export default function PostDialog({
  open,
  onOpenChange,
  post,
  clientId,
  clientName,
  clients = [],
  users = [],
  campaigns = [],
  assets = [],
  workflowStages = DEFAULT_POST_STAGES,
  presetDate,
  isAdmin = false,
  currentUserId,
  defaultTimezone,
  initialValues,
  onSave,
  onDelete,
  onDuplicate,
}) {
  const { toast } = useToast();
  const inputRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [whatsappOpen, setWhatsappOpen] = useState(false);
  const [whatsappNote, setWhatsappNote] = useState("");
  // Admin changed what the client approved: ask before sending it back to them.
  const [sendBackPrompt, setSendBackPrompt] = useState(false);
  const [files, setFiles] = useState([]);
  const [readyProblem, setReadyProblem] = useState("");
  const [removedAssetIds, setRemovedAssetIds] = useState([]);
  const [form, setForm] = useState({});
  // Read through a ref so settings loading late never resets a form that is being typed in.
  const defaultTimezoneRef = useRef(defaultTimezone);
  defaultTimezoneRef.current = defaultTimezone;
  const previewUrls = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);

  useEffect(() => () => previewUrls.forEach((url) => URL.revokeObjectURL(url)), [previewUrls]);

  // Filled when it opens or another post is chosen, never while typing.
  useFillOnOpen(open, [post?.id || "", post ? "" : initialValues?.id || initialValues?.title || "", post ? "" : clientId || "", post ? "" : presetDate || ""], () => {
    setFiles([]);
    setRemovedAssetIds([]);
    setSendBackPrompt(false);
    setWhatsappOpen(false);
    setWhatsappNote("");
    setReadyProblem("");
    // `initialValues` pre-fills a new post (used by Duplicate); `post` is an existing post being edited.
    const source = post || initialValues;
    setForm({
      title: source?.title || "",
      caption: source?.caption || "",
      no_media_needed: Boolean(source?.no_media_needed),
      client_id: source?.client_id || clientId || "",
      campaign_id: source?.campaign_id || "",
      platform: source?.platform || "instagram_post",
      content_format: source?.content_format || "",
      creative_deadline: source?.creative_deadline || "",
      approval_deadline: source?.approval_deadline || "",
      client_feedback: source?.client_feedback || "",
      publish_date: source?.publish_date?.slice(0, 10) || presetDate || todayISO(),
      publish_time: source?.publish_time || "",
      timezone: source?.timezone || defaultTimezoneRef.current || Intl.DateTimeFormat().resolvedOptions().timeZone,
      also_publish_on: Array.isArray(source?.also_publish_on) ? source.also_publish_on : [],
      assigned_copywriter: source?.assigned_copywriter || "",
      assigned_designer: source?.assigned_designer || "",
      account_manager: source?.account_manager || "",
      workflow_stage: source?.workflow_stage || "planned",
      status: source?.status || "draft",
      creative_brief: source?.creative_brief || "",
      design_instructions: source?.design_instructions || "",
      reference_links: source?.reference_links || "",
      internal_notes: source?.internal_notes || "",
      hashtag_groups: source?.hashtag_groups || "",
      audio_link: source?.audio_link || "",
      whiteboard_link: source?.whiteboard_link || "",
      cover_image_url: source?.cover_image_url || "",
    });
  });

  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const availableCampaigns = useMemo(
    () => campaigns.filter((campaign) => campaign.client_id === form.client_id),
    [campaigns, form.client_id],
  );
  const selectedClient = clients.find((client) => client.id === form.client_id);
  const availablePlatforms = useMemo(() => {
    const supported = selectedClient?.supported_platforms;
    const filtered = Array.isArray(supported) && supported.length
      ? PLATFORMS.filter((platform) => supported.includes(platform.value))
      : PLATFORMS;
    return filtered.some((platform) => platform.value === form.platform)
      ? filtered
      : [...filtered, PLATFORMS.find((platform) => platform.value === form.platform)].filter(Boolean);
  }, [selectedClient, form.platform]);
  const crossPostPlatforms = useMemo(() => {
    const supported = selectedClient?.supported_platforms;
    const base = Array.isArray(supported) && supported.length
      ? PLATFORMS.filter((platform) => supported.includes(platform.value))
      : PLATFORMS;
    const extra = (form.also_publish_on || [])
      .filter((value) => !base.some((platform) => platform.value === value))
      .map((value) => PLATFORMS.find((platform) => platform.value === value) || { value, label: value });
    return [...base, ...extra].filter((platform) => platform.value !== form.platform);
  }, [selectedClient, form.platform, form.also_publish_on]);
  const toggleCrossPost = (value) => setForm((current) => ({
    ...current,
    also_publish_on: current.also_publish_on.includes(value)
      ? current.also_publish_on.filter((item) => item !== value)
      : [...current.also_publish_on, value],
  }));
  // Same rules as the database. Staff: production stages only; approved and scheduled
  // posts are read-only except internal notes; published posts are fully read-only.
  const publishedForStaff = !isAdmin && Boolean(post?.id) && isPublished(post);
  const contentLockedForStaff = !isAdmin && Boolean(post?.id) && !publishedForStaff && isContentLocked(post);
  const readOnlyForStaff = publishedForStaff || contentLockedForStaff;
  const mediaLockedForStaff = !isAdmin && Boolean(post?.id) && isMediaLocked(post);
  const staffTargets = post?.id ? movableStages(post, false) : STAFF_STAGES;
  const staffMayUse = (stage) => isAdmin || stage === postStage(post) || staffTargets.includes(stage);
  const stageOptions = workflowStages.filter(staffMayUse);
  const liveAssets = assets.filter((asset) => !removedAssetIds.includes(asset.id));

  const selectFiles = (fileList) => {
    const accepted = [];
    for (const file of Array.from(fileList || [])) {
      if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
        toast({ title: "Unsupported media", description: `${file.name} is not an image or video.`, variant: "destructive" });
      } else if (file.size > MAX_FILE_SIZE) {
        toast({ title: "Media file too large", description: `${file.name} exceeds the 25 MB upload limit.`, variant: "destructive" });
      } else {
        accepted.push(file);
      }
    }
    setFiles((current) => [...current, ...accepted]);
  };

  const copyForWhatsapp = async () => {
    try {
      await copyText(postApprovalWhatsappText({ caption: form.caption }));
      toast({ title: "Copied for WhatsApp", description: "The caption and a short approval message. Send the image with it." });
    } catch {
      toast({ title: "Could not copy", description: "Select the caption and copy it yourself.", variant: "destructive" });
    }
  };

  const submit = async (action = "save") => {
    if (saving) return;
    const stageByAction = {
      draft: "planned",
      internal_review: "internal_review",
      client_approval: "client_approval",
      schedule: "scheduled",
      approved: "approved",
      // The client said yes on WhatsApp; an admin records it (never as the client's own button).
      whatsapp_approved: "approved",
      revisions: "revisions",
      rejected: "rejected",
      published: "published",
      reopen: "revisions",
      send_back: "client_approval",
    };
    const statusByAction = {
      draft: "draft",
      internal_review: "internal_review",
      client_approval: "client_review",
      schedule: "scheduled",
      revisions: "needs_edit",
      rejected: "needs_edit",
      published: "published",
      reopen: "needs_edit",
      send_back: "client_review",
    };
    const targetStatus = statusByAction[action] || form.status;
    const targetStage = stageByAction[action] || form.workflow_stage;
    if (!form.title.trim() || !form.client_id || !form.publish_date) return;
    if (action === "published" && (!post?.id || !isAdmin)) return;
    if (["approved", "whatsapp_approved", "rejected", "reopen"].includes(action) && !isAdmin) return;
    if (post && (post.status === "published" || post.workflow_stage === "published") && targetStage !== "published") {
      toast({ title: "Post already published", description: "Published posts cannot be moved back into production.", variant: "destructive" });
      return;
    }
    if (targetStage === "published" && action !== "published") {
      toast({ title: "Publishing confirmation required", description: "Use Mark as Published after the post is actually published.", variant: "destructive" });
      return;
    }
    if (["approved", "rejected"].includes(targetStage) && action === "save" && post?.workflow_stage !== targetStage) {
      toast({ title: "Use the approval action", description: "Use the explicit Approve or Reject action to record this workflow change.", variant: "destructive" });
      return;
    }
    const urlPattern = /^https?:\/\/\S+/i;
    const links = form.reference_links.split(/\s+/).filter(Boolean);
    if (links.some((link) => !urlPattern.test(link))) {
      toast({ title: "Check reference links", description: "Enter each reference as a complete http:// or https:// URL.", variant: "destructive" });
      return;
    }
    if (form.creative_deadline && form.approval_deadline && form.approval_deadline < form.creative_deadline) {
      toast({ title: "Check the deadlines", description: "The approval deadline cannot be earlier than the creative deadline.", variant: "destructive" });
      return;
    }
    // Same rule as the database: to the client only with a caption and an image
    // or video (or "No image needed"). A post already waiting is not checked again.
    const sendsToClient = targetStage === "client_approval" && postStage(post) !== "client_approval";
    const mediaCount = liveAssets.filter((asset) => ["image", "video", undefined, null, ""].includes(asset.asset_type)).length + files.length;
    const notReady = sendsToClient ? postReadinessProblem({ caption: form.caption, noMediaNeeded: form.no_media_needed, mediaCount, coverImage: form.cover_image_url }) : "";
    setReadyProblem(notReady);
    if (notReady) {
      toast({ title: "Not ready for the client", description: notReady, variant: "destructive" });
      return;
    }
    const payload = {
      title: form.title.trim(),
      caption: form.caption,
      client_id: form.client_id,
      campaign_id: form.campaign_id || undefined,
      platform: form.platform,
      also_publish_on: (form.also_publish_on || []).filter((value) => value !== form.platform),
      content_format: form.content_format || undefined,
      creative_deadline: form.creative_deadline || undefined,
      approval_deadline: form.approval_deadline || undefined,
      client_feedback: form.client_feedback || "",
      publish_date: form.publish_date,
      publish_time: form.publish_time || undefined,
      timezone: form.timezone || undefined,
      assigned_to: form.assigned_copywriter || undefined,
      assigned_copywriter: form.assigned_copywriter || undefined,
      assigned_designer: form.assigned_designer || undefined,
      account_manager: form.account_manager || undefined,
      workflow_stage: targetStage,
      status: targetStatus,
      creative_brief: form.creative_brief,
      design_instructions: form.design_instructions,
      reference_links: form.reference_links,
      internal_notes: form.internal_notes,
      hashtag_groups: form.hashtag_groups,
      audio_link: form.audio_link || undefined,
      whiteboard_link: form.whiteboard_link || undefined,
      cover_image_url: form.cover_image_url || undefined,
      // Only an admin decides this; staff never send it.
      ...(isAdmin ? { no_media_needed: form.no_media_needed ? true : undefined } : {}),
      // Who entered it and when are filled in by the database.
      ...(action === "whatsapp_approved" ? { whatsapp_approval: { note: whatsappNote.trim() } } : {}),
    };
    if (isAdmin && action !== "send_back" && needsClientResend(post, payload, { mediaChanged: files.length > 0 || removedAssetIds.length > 0 })) {
      setSendBackPrompt(true);
      return;
    }
    setSaving(true);
    try {
      await onSave(payload, files, removedAssetIds, { action });
      setSendBackPrompt(false);
      setFiles([]);
      setRemovedAssetIds([]);
      onOpenChange(false);
    } catch (error) {
      console.error("Social post save error:", error);
      toast({ title: "Could not save post", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  // Staff on an approved or scheduled post may still save internal notes, and nothing else.
  const saveNotes = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({ internal_notes: form.internal_notes || "" }, [], [], { action: "notes" });
      onOpenChange(false);
    } catch (error) {
      console.error("Social post notes save error:", error);
      toast({ title: "Could not save notes", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleMarkPublished = async () => {
    if (!post?.id || !isAdmin) return;
    if (!(await confirmAction({
      title: `Mark “${post.title || "this post"}” as published?`,
      description: "Only do this once it is live. Published posts are locked.",
      confirmLabel: "Mark published",
    }))) return;
    await submit("published");
  };

  const titleClient = clients.find((client) => client.id === form.client_id)?.company_name || clientName;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{post ? "Edit Social Post" : "New Social Post"}</DialogTitle>
          {titleClient && <p className="text-sm text-muted-foreground">{titleClient}</p>}
          {post?.id && <ClientDecisionNote post={post} />}
          {readOnlyForStaff && (
            <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
              {publishedForStaff ? "This post is published. Only an administrator can change it." : `${lockedMessage(post)} You can still edit internal notes.`}
            </p>
          )}
        </DialogHeader>
        {contentLockedForStaff && (
          <div className="grid gap-1.5">
            <Label htmlFor="post-internal-notes">Internal notes</Label>
            <Textarea id="post-internal-notes" rows={2} value={form.internal_notes || ""} onChange={(event) => set("internal_notes", event.target.value)} />
          </div>
        )}
        {/* Read-only for staff: the fieldset disables native fields, `inert` blocks the custom dropdowns. */}
        <fieldset
          disabled={readOnlyForStaff}
          inert={readOnlyForStaff ? "" : undefined}
          aria-label={readOnlyForStaff ? "Post details (read-only)" : undefined}
          className={`m-0 grid min-w-0 gap-5 border-0 p-0 py-2 ${readOnlyForStaff ? "opacity-70" : ""}`}
        >
          <section className="grid gap-3">
            <h3 className="border-b pb-2 text-sm font-semibold text-emerald-950 dark:text-emerald-100">Post details</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5 sm:col-span-2"><Label>Post title *</Label><Input autoFocus value={form.title || ""} onChange={(event) => set("title", event.target.value)} placeholder="Post title" /></div>
              <div className="grid gap-1.5"><Label>Client *</Label>
                {/* Only admins can move an existing post to another client. */}
                <Select disabled={!isAdmin && Boolean(post?.id)} value={form.client_id || NO_SELECTION} onValueChange={(value) => setForm((current) => ({
                  ...current,
                  client_id: value === NO_SELECTION ? "" : value,
                  campaign_id: "",
                }))}>
                  <SelectTrigger aria-label="Client"><SelectValue placeholder="Select client" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SELECTION}>Select a client</SelectItem>
                    {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Campaign</Label>
                <Select value={form.campaign_id || NO_SELECTION} onValueChange={(value) => set("campaign_id", value === NO_SELECTION ? "" : value)}>
                  <SelectTrigger><SelectValue placeholder="No campaign" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SELECTION}>No campaign</SelectItem>
                    {availableCampaigns.map((campaign) => <SelectItem key={campaign.id} value={campaign.id}>{campaign.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Platform</Label>
                <Select value={form.platform} onValueChange={(value) => set("platform", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{availablePlatforms.map((platform) => <SelectItem key={platform.value} value={platform.value}>{platform.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <fieldset className="grid gap-1.5 sm:col-span-2">
                <legend className="text-sm font-medium">Also publish on</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {crossPostPlatforms.map((platform) => (
                    <label key={platform.value} className="inline-flex items-center gap-2 text-sm">
                      <input type="checkbox" className="accent-emerald-600" checked={form.also_publish_on?.includes(platform.value) || false} onChange={() => toggleCrossPost(platform.value)} />
                      {platform.label}
                    </label>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">One post on several platforms counts as one deliverable towards the monthly content target.</p>
              </fieldset>
              <div className="grid gap-1.5"><Label>Content format</Label>
                <Select value={form.content_format || NO_SELECTION} onValueChange={(value) => set("content_format", value === NO_SELECTION ? "" : value)}>
                  <SelectTrigger><SelectValue placeholder="Choose a format" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SELECTION}>Not specified</SelectItem>
                    {CONTENT_FORMATS.map((format) => <SelectItem key={format} value={format}>{format}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>Publish date *</Label><Input type="date" value={form.publish_date || ""} onChange={(event) => set("publish_date", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Publish time</Label><Input type="time" value={form.publish_time || ""} onChange={(event) => set("publish_time", event.target.value)} /></div>
              {[
                ["assigned_copywriter", "Copywriter"],
                ["assigned_designer", "Designer"],
                ["account_manager", "Account manager"],
              ].map(([key, label]) => (
                <div key={key} className="grid gap-1.5"><Label>{label}</Label>
                  <Select value={form[key] || NO_SELECTION} onValueChange={(value) => set(key, value === NO_SELECTION ? "" : value)}>
                    <SelectTrigger><SelectValue placeholder={`Assign ${label.toLowerCase()}`} /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_SELECTION}>Unassigned</SelectItem>
                      {users.map((member) => <SelectItem key={member.id} value={member.id}>{member.full_name || member.email}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </section>

          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium">More options</summary>
            <div className="mt-3 grid gap-1.5 sm:max-w-sm">
              <Label htmlFor="post-timezone">Timezone</Label>
              <Input id="post-timezone" value={form.timezone || ""} onChange={(event) => set("timezone", event.target.value)} placeholder="e.g. Asia/Kolkata" />
              <p className="text-xs text-muted-foreground">Defaults to the workspace timezone.</p>
            </div>
          </details>

          <section className="grid gap-3">
            <h3 className="border-b pb-2 text-sm font-semibold text-emerald-950 dark:text-emerald-100">Content and creative</h3>
            <div className="grid gap-1.5"><Label>Caption</Label><Textarea rows={4} value={form.caption || ""} onChange={(event) => set("caption", event.target.value)} placeholder="Write the post copy…" /></div>
            <div className="grid gap-1.5"><Label>Hashtags</Label><Textarea rows={2} value={form.hashtag_groups || ""} onChange={(event) => set("hashtag_groups", event.target.value)} placeholder="#brand #campaign" /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label>Creative brief</Label><Textarea rows={3} value={form.creative_brief || ""} onChange={(event) => set("creative_brief", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Design instructions</Label><Textarea rows={3} value={form.design_instructions || ""} onChange={(event) => set("design_instructions", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Creative deadline</Label><Input type="date" value={form.creative_deadline || ""} onChange={(event) => set("creative_deadline", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Approval deadline</Label><Input type="date" value={form.approval_deadline || ""} onChange={(event) => set("approval_deadline", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Reference links (one URL per line)</Label><Textarea rows={2} value={form.reference_links || ""} onChange={(event) => set("reference_links", event.target.value)} placeholder="https://example.com/reference" /></div>
              {!contentLockedForStaff && <div className="grid gap-1.5"><Label htmlFor="post-internal-notes-edit">Internal notes</Label><Textarea id="post-internal-notes-edit" rows={2} value={form.internal_notes || ""} onChange={(event) => set("internal_notes", event.target.value)} /></div>}
              <div className="grid gap-1.5 sm:col-span-2"><Label>Client feedback / revision notes</Label><Textarea rows={2} value={form.client_feedback || ""} onChange={(event) => set("client_feedback", event.target.value)} placeholder="Feedback from the client or requested revisions" /></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label>Audio link</Label><Input type="url" value={form.audio_link || ""} onChange={(event) => set("audio_link", event.target.value)} /></div>
              <div className="grid gap-1.5"><Label>Whiteboard/reference board</Label><Input type="url" value={form.whiteboard_link || ""} onChange={(event) => set("whiteboard_link", event.target.value)} /></div>
            </div>
          </section>

          <section className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
              <h3 className="text-sm font-semibold text-emerald-950 dark:text-emerald-100">Media</h3>
              {!mediaLockedForStaff && <Button type="button" size="sm" variant="outline" onClick={() => inputRef.current?.click()}><Upload className="mr-2 h-4 w-4" />Add image/video</Button>}
              <input
                ref={inputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(event) => { selectFiles(event.target.files); event.target.value = ""; }}
              />
            </div>
            {isAdmin && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={Boolean(form.no_media_needed)} onChange={(event) => set("no_media_needed", event.target.checked)} />
                No image needed (a text-only post)
              </label>
            )}
            <p className="text-xs text-muted-foreground">Images and videos up to 25 MB each. They are private: only people who can open this post, and the client when it is sent for approval, can see them.</p>
            {(liveAssets.length > 0 || files.length > 0) && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {liveAssets.map((asset) => (
                  <div key={asset.id} className="relative overflow-hidden rounded-lg border border-border">
                    {asset.asset_type === "video"
                      ? <StoredVideo src={asset.file_url} controls className="h-28 w-full object-cover" />
                      : <StoredImage src={asset.file_url} alt={asset.file_name || "Post media"} className="h-28 w-full object-cover" />}
                    {/* Same rule as the database: admins, or staff on their own unlocked post. */}
                    {canDeleteMedia(post, { isAdmin, userId: currentUserId }) && <Button type="button" size="icon" variant="destructive" className="absolute right-1 top-1 h-7 w-7" aria-label={`Remove ${asset.file_name || "media"}`} onClick={() => setRemovedAssetIds((current) => [...current, asset.id])}><Trash2 className="h-3.5 w-3.5" /></Button>}
                  </div>
                ))}
                {files.map((file, index) => (
                  <div key={`${file.name}-${index}`} className="relative overflow-hidden rounded-lg border border-border">
                    {file.type.startsWith("video/")
                      ? <video src={previewUrls[index]} controls className="h-28 w-full object-cover" />
                      : <img src={previewUrls[index]} alt={file.name} className="h-28 w-full object-cover" />}
                    <Button type="button" size="icon" variant="destructive" className="absolute right-1 top-1 h-7 w-7" aria-label={`Remove ${file.name}`} onClick={() => setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid gap-1.5 sm:max-w-sm"><Label>Cover image URL (optional)</Label><Input type="url" value={form.cover_image_url || ""} onChange={(event) => set("cover_image_url", event.target.value)} /></div>
          </section>

          <section className="grid gap-3">
            <h3 className="border-b pb-2 text-sm font-semibold text-emerald-950 dark:text-emerald-100">Production workflow</h3>
            <div className="grid gap-1.5 sm:max-w-sm"><Label>Production stage</Label>
              <Select value={form.workflow_stage} onValueChange={(value) => {
                if (!isAdmin && !STAFF_STAGES.includes(value)) {
                  toast({ title: "Administrator only", description: "Only an administrator can move a post to this stage.", variant: "destructive" });
                  return;
                }
                if (["approved", "published", "rejected", "revisions"].includes(value)) {
                  toast({ title: "Use a workflow action", description: "Use the workflow buttons to approve, publish, reject, or request revisions.", variant: "destructive" });
                  return;
                }
                set("workflow_stage", value);
              }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{stageOptions.map((stage) => <SelectItem key={stage} value={stage}>{stage.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase())}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                ["draft", "Save Draft", "planned"],
                ["internal_review", "Submit for Internal Review", "internal_review"],
                ["client_approval", "Submit for Client Approval", "client_approval"],
                ...(isAdmin ? [["schedule", "Schedule"]] : []),
              ].filter(([, , stage]) => !stage || staffMayUse(stage)).map(([action, label]) => (
                <Button key={action} type="button" variant="outline" size="sm" onClick={() => submit(action)} disabled={saving || readOnlyForStaff || !form.title?.trim() || !form.client_id}>{label}</Button>
              ))}
              {canReopen(post, isAdmin) && (
                <Button type="button" variant="outline" size="sm" onClick={() => submit("reopen")} disabled={saving}>Reopen for changes</Button>
              )}
              {post?.id && isAdmin && (
                <>
                  <Button type="button" variant="outline" size="sm" onClick={() => submit("approved")} disabled={saving}>Approve</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setWhatsappOpen((value) => !value)} disabled={saving} aria-expanded={whatsappOpen}>Client approved on WhatsApp</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => submit("revisions")} disabled={saving}>Request Revisions</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => submit("rejected")} disabled={saving}>Reject</Button>
                  <Button type="button" variant="outline" size="sm" onClick={handleMarkPublished} disabled={saving}>Mark as Published</Button>
                </>
              )}
            </div>
            {post?.whatsapp_approval && (
              <p className="rounded-md border px-3 py-2 text-sm" role="note">
                Approved by client on WhatsApp · entered by {post.whatsapp_approval.entered_by_name || "us"}{post.whatsapp_approval.entered_at ? ` on ${new Date(post.whatsapp_approval.entered_at).toLocaleString()}` : ""}{post.whatsapp_approval.note ? ` · "${post.whatsapp_approval.note}"` : ""}
              </p>
            )}
            {isAdmin && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={copyForWhatsapp} disabled={!form.caption?.trim()}><Copy className="mr-1 h-4 w-4" aria-hidden="true" />Copy for WhatsApp</Button>
              </div>
            )}
            {isAdmin && post?.id && whatsappOpen && (
              <div className="space-y-2 rounded-md border p-3">
                <Label htmlFor="whatsapp-approval-note">Note (optional)</Label>
                <Input id="whatsapp-approval-note" value={whatsappNote} onChange={(event) => setWhatsappNote(event.target.value)} maxLength={1000} placeholder="For example: said OK at 4 pm" />
                <p className="text-xs text-muted-foreground">Saved as entered by you, with the date. It does not show as if the client pressed Approve.</p>
                <Button type="button" size="sm" onClick={() => submit("whatsapp_approved")} disabled={saving}>{saving ? "Saving…" : "Save: approved by client on WhatsApp"}</Button>
              </div>
            )}
            {readyProblem && <p role="alert" className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">{readyProblem}</p>}
            <p className="text-xs text-muted-foreground">Production stage is tracked separately from publishing status. A post is only marked published after explicit confirmation.</p>
          </section>
        </fieldset>
        {sendBackPrompt && (
          <div role="alertdialog" aria-labelledby="send-back-title" className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
            <p id="send-back-title" className="font-medium">The client approved this post.</p>
            <p>Saving these changes sends it back to them for approval. Their earlier approval stays in the history.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setSendBackPrompt(false)} disabled={saving}>Keep editing</Button>
              <Button type="button" size="sm" onClick={() => submit("send_back")} disabled={saving}>{saving ? "Saving…" : "Save and send back to the client"}</Button>
            </div>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex gap-2">
            {post?.id && onDelete && <Button type="button" variant="destructive" onClick={() => onDelete(post)} disabled={saving}>Delete Post</Button>}
            {post?.id && onDuplicate && <Button type="button" variant="outline" onClick={() => onDuplicate(post)} disabled={saving}><Copy className="mr-2 h-4 w-4" />Duplicate post</Button>}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button type="button" onClick={() => (contentLockedForStaff ? saveNotes() : submit("save"))} disabled={saving || publishedForStaff || (!contentLockedForStaff && (!form.title?.trim() || !form.client_id || !form.publish_date))}>
              {saving ? "Saving…" : contentLockedForStaff ? "Save notes" : post ? "Save Changes" : "Save Post"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
