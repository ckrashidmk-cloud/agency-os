import { StoredImage } from "@/components/StoredFile";
import { db } from "@/lib/dataClient";
import { confirmAction } from "@/components/ConfirmDialog";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addMonths, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek, subMonths } from "date-fns";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileText,
  Kanban,
  List,
  Megaphone,
  Plus,
} from "lucide-react";

import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import CalendarGrid from "@/components/content/CalendarGrid";
import CampaignDialog from "@/components/content/CampaignDialog";
import MonthlyPlanDialog from "@/components/content/MonthlyPlanDialog";
import PostDialog from "@/components/content/PostDialog";
import GeneratePostsDialog from "@/components/content/GeneratePostsDialog";
import DayPostsDialog from "@/components/content/DayPostsDialog";
import { PLATFORMS, PLATFORM_MAP } from "@/components/content/platforms";
import { useToast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { formatDate, todayISO } from "@/lib/format";
import { useSearchParams } from "react-router-dom";
import { isAwaitingApproval } from "@/lib/attention";
import BoardView from "@/components/content/BoardView";
import LateBadge from "@/components/content/LateBadge";
import { startRequestWork } from "@/lib/clientRequests";
import {
  approvalLogError,
  filterByAssignment,
  duplicatePostValues,
  isClientApproved,
  isContentLocked,
  isMediaLocked,
  isPostLate,
  lateReason,
  postChangeError,
  postStage,
  isWaitingButNotReady,
  stageLabel,
  stagePatch,
} from "@/lib/postRules";
import {
  countDeliverables,
  fixedHolidaysForMonth,
  isUntouchedGeneratedPost,
  latestBatchId,
  monthBounds,
  postPlatforms,
  readImportantDates,
} from "@/lib/contentPlanning";


const ALL_CLIENTS = "__all_clients__";
const ALL_CAMPAIGNS = "__all_campaigns__";
const POST_STAGES = ["planned", "writing", "design", "internal_review", "client_approval", "approved", "scheduled", "published", "revisions", "rejected", "failed"];
const APPROVAL_LOG_STATUS = { client_approval: "pending", approved: "approved", rejected: "rejected", revisions: "needs_edit" };

function SummaryStat({ label, value, tone = "default" }) {
  const tones = {
    default: "text-foreground",
    emerald: "text-emerald-700 dark:text-emerald-300",
    amber: "text-amber-700 dark:text-amber-300",
    rose: "text-rose-600 dark:text-rose-400",
    blue: "text-blue-700 dark:text-blue-300",
  };
  return (
    <span className="inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
      <span className={`text-base font-bold ${tones[tone]}`}>{value}</span>
      <span className="text-xs text-muted-foreground">{label}</span>
    </span>
  );
}

const isPhone = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 767px)").matches);

function ViewButton({ active, onClick, children }) {
  return (
    <Button type="button" size="sm" variant={active ? "default" : "outline"} onClick={onClick}>
      {children}
    </Button>
  );
}

function parseObject(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function workflowBadgeClass(stage) {
  if (["published", "approved", "scheduled"].includes(stage)) return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200";
  if (["client_approval", "client_review", "internal_review", "revisions", "needs_edit"].includes(stage)) return "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200";
  if (["failed", "rejected"].includes(stage)) return "bg-rose-100 text-rose-900 dark:bg-rose-950/60 dark:text-rose-200";
  return "bg-muted text-muted-foreground";
}

export default function ContentCalendar() {
  const { user } = useAuth();
  const { toast } = useToast();
  const lookups = useLookups();
  const { settings: workspaceSettings } = useWorkspaceSettings();
  const workspaceTimezone = workspaceSettings?.timezone;
  const isAdmin = user?.role === "admin";

  const [monthDate, setMonthDate] = useState(new Date());
  const [selectedClient, setSelectedClient] = useState(ALL_CLIENTS);
  const [selectedCampaign, setSelectedCampaign] = useState(ALL_CAMPAIGNS);
  const [view, setView] = useState(() => (isPhone() ? "list" : "month"));
  const [posts, setPosts] = useState([]);
  const [monthlyPosts, setMonthlyPosts] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [monthlyPlans, setMonthlyPlans] = useState([]);
  const [mediaAssets, setMediaAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [postDialogOpen, setPostDialogOpen] = useState(false);
  const [editingPost, setEditingPost] = useState(null);
  const [presetDate, setPresetDate] = useState(null);
  const [campaignDialogOpen, setCampaignDialogOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState(null);
  const [campaignPosts, setCampaignPosts] = useState([]);
  const [monthlyPlanOpen, setMonthlyPlanOpen] = useState(false);
  const [editingMonthlyPlan, setEditingMonthlyPlan] = useState(null);
  const [selectedPostAssets, setSelectedPostAssets] = useState([]);
  const [duplicateSource, setDuplicateSource] = useState(null);
  const [generateConfig, setGenerateConfig] = useState(null);
  const [dayList, setDayList] = useState(null);
  const [assignment, setAssignment] = useState(() => (isAdmin ? "all" : "mine"));
  const [lateOnly, setLateOnly] = useState(false);
  // ?stage=approval (from the Dashboard) shows only posts waiting for approval.
  const [approvalOnly, setApprovalOnly] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const today = todayISO();
  const partiallySavedPostRef = useRef(null);
  const uploadedMediaRef = useRef(new Set());
  const deletedAssetRef = useRef(new Set());

  const selectedClientRecord = lookups.clients.find((client) => client.id === selectedClient);
  const dateRange = useMemo(() => {
    if (view === "week") {
      return { start: startOfWeek(monthDate), end: endOfWeek(monthDate) };
    }
    return { start: startOfMonth(monthDate), end: endOfMonth(monthDate) };
  }, [monthDate, view]);

  const fetchPlannerData = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const start = format(dateRange.start, "yyyy-MM-dd");
    const end = format(dateRange.end, "yyyy-MM-dd");
    const monthStart = format(startOfMonth(monthDate), "yyyy-MM-dd");
    const monthEnd = format(endOfMonth(monthDate), "yyyy-MM-dd");
    try {
      const clientQuery = selectedClient === ALL_CLIENTS ? {} : { client_id: selectedClient };
      const [postResult, monthlyPostResult, campaignResult, planResult, templateResult] = await Promise.all([
        db.entities.SocialPost.filter(
          { ...clientQuery, publish_date: { $gte: start, $lte: end } },
          { sort: "publish_date", limit: 500 },
        ),
        db.entities.SocialPost.filter(
          { ...clientQuery, publish_date: { $gte: monthStart, $lte: monthEnd } },
          { sort: "publish_date", limit: 1000 },
        ),
        db.entities.Campaign.filter(clientQuery, { sort: "start_date", limit: 500 }),
        db.entities.MonthlyPlan.filter(
          { month: monthDate.getMonth() + 1, year: monthDate.getFullYear(), is_template: { $ne: true } },
          { limit: 500 },
        ),
        db.entities.MonthlyPlan.filter({ is_template: true }, { limit: 500 }),
      ]);
      const loadedPosts = postResult.items || [];
      const postIds = loadedPosts.map((post) => post.id).filter(Boolean);
      const assetsResult = postIds.length
        ? await db.entities.MediaAsset.filter({ post_id: { $in: postIds } }, { limit: 1000 })
        : { items: [] };

      setPosts(loadedPosts);
      setMonthlyPosts(monthlyPostResult.items || []);
      setCampaigns(campaignResult.items || []);
      setMonthlyPlans([
        ...(planResult.items || []).filter((plan) => selectedClient === ALL_CLIENTS || plan.client_id === selectedClient),
        ...(templateResult.items || []),
      ]);
      setMediaAssets(assetsResult.items || []);
    } catch (error) {
      console.error("Content planner load failed:", error);
      setLoadError(error.message || "Please try again.");
      toast({ title: "Could not load planner data", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [dateRange, monthDate, selectedClient, toast]);

  useEffect(() => {
    fetchPlannerData();
  }, [fetchPlannerData]);

  useEffect(() => {
    setSelectedCampaign(ALL_CAMPAIGNS);
  }, [selectedClient]);

  const assetsByPost = useMemo(() => {
    const map = {};
    for (const asset of mediaAssets) {
      (map[asset.post_id] ||= []).push(asset);
    }
    return map;
  }, [mediaAssets]);

  const campaignMap = useMemo(
    () => Object.fromEntries(campaigns.map((campaign) => [campaign.id, campaign])),
    [campaigns],
  );

  // Waiting for the client but without a caption or an image (sent before the rule).
  const notReadyPosts = useMemo(() => {
    const mediaByPost = {};
    mediaAssets.forEach((asset) => {
      if (["image", "video", undefined, null, ""].includes(asset.asset_type) && asset.file_url) mediaByPost[asset.post_id] = (mediaByPost[asset.post_id] || 0) + 1;
    });
    return posts.filter((post) => isWaitingButNotReady(post, mediaByPost[post.id] || 0));
  }, [posts, mediaAssets]);
  const filteredPosts = useMemo(() => filterByAssignment(posts, { mode: assignment, userId: user?.id })
    .filter((post) => selectedCampaign === ALL_CAMPAIGNS || post.campaign_id === selectedCampaign)
    .filter((post) => !lateOnly || isPostLate(post, today))
    .filter((post) => !approvalOnly || isAwaitingApproval(post))
    .map((post) => ({
      ...post,
      late: lateReason(post, today),
      media_assets: assetsByPost[post.id] || [],
      assigned_to_name: lookups.userMap[post.assigned_to]?.full_name || lookups.userMap[post.assigned_to]?.email,
    }))
    .sort((a, b) => `${a.publish_date} ${a.publish_time || ""}`.localeCompare(`${b.publish_date} ${b.publish_time || ""}`)),
  [posts, assignment, user?.id, selectedCampaign, lateOnly, approvalOnly, today, assetsByPost, lookups.userMap]);

  const activePlans = monthlyPlans.filter((plan) => !plan.is_template);
  const planByClient = Object.fromEntries(activePlans.map((plan) => [plan.client_id, plan]));
  const target = (selectedClient === ALL_CLIENTS ? lookups.clients : [selectedClientRecord])
    .filter(Boolean)
    .reduce((total, client) => total + Number(planByClient[client.id]?.content_target ?? client.monthly_content_target ?? 0), 0);
  const filteredMonthlyPosts = filterByAssignment(monthlyPosts, { mode: assignment, userId: user?.id })
    .filter((post) => selectedCampaign === ALL_CAMPAIGNS || post.campaign_id === selectedCampaign);
  const lateCount = filteredMonthlyPosts.filter((post) => isPostLate(post, today)).length;
  const stages = filteredMonthlyPosts.map((post) => post.workflow_stage || post.status || "planned");
  const stats = [
    { label: "target", value: target, tone: "emerald" },
    { label: "planned", value: filteredMonthlyPosts.length },
    { label: "in production", value: stages.filter((stage) => ["writing", "design", "internal_review"].includes(stage)).length, tone: "blue" },
    // Only posts in the month on screen (monthlyPosts), named so it reads that way.
    { label: `awaiting client in ${format(monthDate, "MMMM")}`, value: stages.filter((stage) => stage === "client_approval" || stage === "client_review").length, tone: "amber" },
    { label: "approved", value: stages.filter((stage) => stage === "approved").length, tone: "emerald" },
    { label: "scheduled", value: filteredMonthlyPosts.filter((post) => post.workflow_stage === "scheduled" || (!post.workflow_stage && post.status === "scheduled")).length },
    { label: "published", value: filteredMonthlyPosts.filter((post) => post.workflow_stage === "published" || (!post.workflow_stage && post.status === "published")).length, tone: "emerald" },
    { label: "remaining", value: Math.max(0, target - filteredMonthlyPosts.length), tone: "amber" },
    { label: "late", value: lateCount, tone: lateCount ? "rose" : "default" },
  ];

  const platformsInUse = useMemo(() => {
    const used = new Set(filteredPosts.flatMap(postPlatforms));
    return PLATFORMS.filter((platform) => used.has(platform.value));
  }, [filteredPosts]);

  const planForClient = selectedClient === ALL_CLIENTS ? null : planByClient[selectedClient];
  const platformProgress = useMemo(() => {
    if (selectedClient === ALL_CLIENTS) return [];
    const targets = parseObject(planForClient?.platform_targets_json);
    const { byPlatform } = countDeliverables(monthlyPosts.filter((post) => post.client_id === selectedClient));
    const keys = [...new Set([...Object.keys(targets).filter((key) => Number(targets[key]) > 0), ...Object.keys(byPlatform)])];
    return keys.map((key) => ({
      platform: key,
      label: PLATFORM_MAP[key]?.label || key,
      count: byPlatform[key] || 0,
      target: Number(targets[key]) > 0 ? Number(targets[key]) : null,
    }));
  }, [selectedClient, planForClient, monthlyPosts]);

  const importantDatesByDay = useMemo(() => {
    const map = {};
    const add = (date, name) => {
      const names = (map[date] ||= []);
      if (!names.includes(name)) names.push(name);
    };
    const months = new Set([format(dateRange.start, "yyyy-M"), format(dateRange.end, "yyyy-M")]);
    for (const key of months) {
      const [year, month] = key.split("-").map(Number);
      fixedHolidaysForMonth(year, month).forEach((item) => add(item.date, item.name));
    }
    activePlans.forEach((plan) => readImportantDates(plan).list.forEach((item) => add(item.date, item.name)));
    return map;
  }, [activePlans, dateRange]);

  const resetPostDrafts = () => {
    partiallySavedPostRef.current = null;
    // A post opened from a client's request is linked only if that same form is saved.
    if (requestForPostRef.current) requestForPostRef.current = null;
    uploadedMediaRef.current.clear();
    deletedAssetRef.current.clear();
  };

  const openNewPost = (day) => {
    resetPostDrafts();
    setDuplicateSource(null);
    setPresetDate(typeof day === "string" ? day : (day ? format(day, "yyyy-MM-dd") : todayISO()));
    setEditingPost(null);
    setSelectedPostAssets([]);
    setPostDialogOpen(true);
  };

  const openEditPost = async (post) => {
    resetPostDrafts();
    setDuplicateSource(null);
    setEditingPost(post);
    setPresetDate(null);
    const assets = assetsByPost[post.id];
    setSelectedPostAssets(assets || []);
    setPostDialogOpen(true);
    if (!assets) {
      try {
        const result = await db.entities.MediaAsset.filter({ post_id: post.id }, { limit: 100 });
        setSelectedPostAssets(result.items || []);
      } catch (error) {
        console.error("Post media load failed:", error);
        toast({ title: "Could not load post media", description: error.message || "Please try again.", variant: "destructive" });
      }
    }
  };

  const openDuplicatePost = (post) => {
    resetPostDrafts();
    setDuplicateSource(duplicatePostValues(post));
    setEditingPost(null);
    setPresetDate(null);
    setSelectedPostAssets([]);
    setPostDialogOpen(true);
    toast({ title: "Duplicate ready", description: "Copy, caption and brief are filled in. Media is not copied. Check the date, then save." });
  };

  const loadMonthPostsForClient = useCallback(async (clientId, year, month) => {
    const { start, end } = monthBounds(year, month);
    const result = await db.entities.SocialPost.filter(
      { client_id: clientId, publish_date: { $gte: start, $lte: end } },
      { limit: 2000 },
    );
    return result.items || [];
  }, []);

  const undoBatch = async (batchId) => {
    if (!isAdmin || !batchId) return;
    try {
      const result = await db.entities.SocialPost.filter({ batch_id: batchId }, { limit: 2000 });
      const batchPosts = result.items || [];
      const ids = batchPosts.map((post) => post.id);
      const media = ids.length ? (await db.entities.MediaAsset.filter({ post_id: { $in: ids } }, { limit: 5000 })).items || [] : [];
      const mediaCount = media.reduce((map, asset) => ({ ...map, [asset.post_id]: (map[asset.post_id] || 0) + 1 }), {});
      const removable = batchPosts.filter((post) => isUntouchedGeneratedPost(post, mediaCount[post.id] || 0));
      const kept = batchPosts.length - removable.length;
      if (!removable.length) {
        toast({ title: "Nothing to undo", description: "Every post in this batch has been edited or moved on, so all of them were kept." });
        return;
      }
      if (!(await confirmAction({
        title: `Remove ${removable.length} untouched generated post${removable.length === 1 ? "" : "s"}?`,
        description: `They are deleted.${kept ? ` ${kept} edited post${kept === 1 ? " is" : "s are"} kept.` : ""} This cannot be undone.`,
        confirmLabel: "Remove posts",
        destructive: true,
      }))) return;
      let removed = 0;
      for (const post of removable) {
        await db.entities.SocialPost.delete(post.id);
        removed += 1;
      }
      toast({ title: `Removed ${removed} generated post${removed === 1 ? "" : "s"}`, description: kept ? `${kept} edited post${kept === 1 ? " was" : "s were"} kept.` : undefined });
    } catch (error) {
      console.error("Undo batch failed:", error);
      toast({ title: "Could not undo the batch", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      await fetchPlannerData();
    }
  };

  const getUndoableBatch = (clientId) => {
    if (!clientId) return null;
    const clientPosts = monthlyPosts.filter((post) => post.client_id === clientId);
    const batchId = latestBatchId(clientPosts);
    if (!batchId) return null;
    const count = clientPosts.filter((post) => post.batch_id === batchId && isUntouchedGeneratedPost(post, (assetsByPost[post.id] || []).length)).length;
    return { batchId, count };
  };

  const startGenerate = ({ client, platformTargets, importantDates }) => {
    if (!isAdmin) return;
    const year = monthDate.getFullYear();
    const month = monthDate.getMonth() + 1;
    const seen = new Set();
    const merged = [...importantDates, ...fixedHolidaysForMonth(year, month)]
      .filter((item) => {
        const key = `${item.date}|${item.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    setMonthlyPlanOpen(false);
    setGenerateConfig({ client, platformTargets, importantDates: merged, year, month });
  };

  const createGeneratedPosts = async (payloads, batchId) => {
    if (!isAdmin) throw new Error("Only an administrator can generate posts.");
    let created = 0;
    try {
      for (const payload of payloads) {
        await db.entities.SocialPost.create(payload);
        created += 1;
      }
    } finally {
      await fetchPlannerData();
    }
    toast({
      title: `Created ${created} planned post${created === 1 ? "" : "s"}`,
      description: "Undo removes only posts from this batch that nobody has touched.",
      action: <ToastAction altText="Undo generated posts" onClick={() => undoBatch(batchId)}>Undo</ToastAction>,
    });
  };

  const loadPreviousPlan = async (clientId) => {
    const previous = subMonths(monthDate, 1);
    const result = await db.entities.MonthlyPlan.filter(
      { client_id: clientId, month: previous.getMonth() + 1, year: previous.getFullYear(), is_template: { $ne: true } },
      { limit: 1 },
    );
    return result.items?.[0] || null;
  };

  const openCampaign = async (campaign) => {
    setEditingCampaign(campaign);
    setCampaignPosts([]);
    setCampaignDialogOpen(true);
    try {
      const result = await db.entities.SocialPost.filter({ campaign_id: campaign.id }, { sort: "publish_date", limit: 500 });
      setCampaignPosts(result.items || []);
    } catch (error) {
      console.error("Campaign posts load failed:", error);
      toast({ title: "Could not load campaign posts", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  const openCampaignPost = (post) => {
    setCampaignDialogOpen(false);
    setEditingCampaign(null);
    openEditPost(post);
  };

  // Approval history is permanent; staff may add only "pending" entries (same as the database).
  const recordApproval = async (entry) => {
    const ruleError = approvalLogError(entry, { isAdmin });
    if (ruleError) throw new Error(ruleError);
    await db.entities.ApprovalLog.create(entry);
  };

  const handlePostSave = async (postData, filesToUpload = [], removedAssetIds = [], { action = "save" } = {}) => {
    if (["approved", "whatsapp_approved", "rejected", "published"].includes(action) && !isAdmin) {
      throw new Error("Only an administrator can approve, reject, or publish a post.");
    }
    // Same rules the database enforces; checked here for a clear message.
    const ruleError = postChangeError({ current: editingPost, next: { ...(editingPost || {}), ...postData }, isAdmin });
    if (ruleError) throw new Error(ruleError);
    if (!isAdmin && editingPost && isMediaLocked(editingPost) && (filesToUpload.length || removedAssetIds.length)) {
      throw new Error("Only an administrator can change the media of an approved, scheduled or published post.");
    }
    let savedPost;
    const existingPostId = editingPost?.id || partiallySavedPostRef.current;
    // Sent to the client with new files: the database checks for an image when the
    // post moves to client approval, so the files go up first and the stage after.
    const holdStage = postData.workflow_stage === "client_approval"
      && postStage(editingPost) !== "client_approval"
      && filesToUpload.length > 0;
    const firstSave = holdStage
      ? { ...postData, workflow_stage: editingPost ? postStage(editingPost) : "planned", status: editingPost ? editingPost.status || "draft" : "draft" }
      : postData;
    if (existingPostId) {
      savedPost = await db.entities.SocialPost.update(existingPostId, firstSave, editingPost?.id === existingPostId ? { base: editingPost } : {});
    } else {
      savedPost = await db.entities.SocialPost.create({ ...firstSave, created_by: user?.id });
    }
    const postId = savedPost?.id || existingPostId;
    if (!postId) throw new Error("The post was saved without an ID; media and workflow updates cannot be attached.");
    partiallySavedPostRef.current = postId;
    // Made from a client's request (Client requests "Create content post"): the request is In progress.
    const fromRequest = requestForPostRef.current;
    if (fromRequest && !existingPostId) {
      requestForPostRef.current = null;
      try {
        await startRequestWork(fromRequest, { outcome: "post", post_id: postId });
      } catch (error) {
        toast({ title: "Post saved, but the request was not updated", description: error.message || "Open Client requests and try again.", variant: "destructive" });
      }
    }
    if (action === "published") {
      await db.entities.SocialPost.update(postId, { published_at: new Date().toISOString() });
    }
    if (removedAssetIds.length) {
      await Promise.all(removedAssetIds
        .filter((assetId) => !deletedAssetRef.current.has(assetId))
        .map(async (assetId) => {
          await db.entities.MediaAsset.delete(assetId);
          deletedAssetRef.current.add(assetId);
        }));
    }
    for (const file of filesToUpload) {
      const uploadKey = `${file.name}:${file.size}:${file.lastModified}`;
      if (uploadedMediaRef.current.has(uploadKey)) continue;
      // The media record's id is chosen first, so the file is stored under it.
      const assetId = crypto.randomUUID();
      const result = await db.integrations.Core.UploadFile(file, { entity: "MediaAsset", recordId: assetId });
      if (!result?.file_url) throw new Error(`Upload did not return a file URL for ${file.name}.`);
      await db.entities.MediaAsset.create({
        id: assetId,
        post_id: postId,
        file_url: result.file_url,
        asset_type: file.type.startsWith("video/") ? "video" : "image",
        file_name: file.name,
        file_size: file.size,
      });
      uploadedMediaRef.current.add(uploadKey);
    }
    if (holdStage) {
      // The files are in: now the post can go to the client.
      savedPost = await db.entities.SocialPost.update(postId, { workflow_stage: postData.workflow_stage, status: postData.status });
    }
    if (action === "send_back") {
      // The client's earlier approval stays in the history; this records why it is back with them.
      await recordApproval({
        post_id: postId,
        client_id: postData.client_id,
        status: "pending",
        action: "sent_back_to_client",
        note: "Changed after client approval and sent back",
        approved_by: user?.id,
      });
    } else if (["client_approval", "approved", "whatsapp_approved", "revisions", "rejected", "reopen"].includes(action)) {
      await recordApproval({
        post_id: postId,
        client_id: postData.client_id,
        status: ["approved", "whatsapp_approved"].includes(action) ? "approved" : action === "rejected" ? "rejected" : ["revisions", "reopen"].includes(action) ? "needs_edit" : "pending",
        approved_by: ["approved", "whatsapp_approved", "rejected", "reopen"].includes(action) ? user?.id : undefined,
        client_feedback: postData.client_feedback || "",
        ...(action === "reopen" ? { action: "reopened", note: "Reopened for changes" } : {}),
        ...(action === "whatsapp_approved" ? { note: "Approved by client on WhatsApp (entered by us)" } : {}),
      });
    }
    partiallySavedPostRef.current = null;
    uploadedMediaRef.current.clear();
    deletedAssetRef.current.clear();
    setPostDialogOpen(false);
    setEditingPost(null);
    await fetchPlannerData();
  };

  const changePostStage = async (post, stage) => {
    const patch = stagePatch(post, stage);
    const ruleError = postChangeError({ current: post, next: { ...post, ...patch }, isAdmin });
    if (ruleError) {
      toast({ title: "Not allowed", description: ruleError, variant: "destructive" });
      return;
    }
    if (stage === "published" && !(await confirmAction({
      title: `Mark “${post.title || "this post"}” as published?`,
      description: "Only do this once it is live. Published posts are locked.",
      confirmLabel: "Mark published",
    }))) return;
    const previous = posts;
    setPosts((current) => current.map((item) => (item.id === post.id ? { ...item, ...patch } : item)));
    try {
      await db.entities.SocialPost.update(post.id, patch);
      if (APPROVAL_LOG_STATUS[stage]) {
        // An admin moving an approved or scheduled post to revisions is a reopen.
        const reopened = stage === "revisions" && isContentLocked(post);
        await recordApproval({
          post_id: post.id,
          client_id: post.client_id,
          status: APPROVAL_LOG_STATUS[stage],
          approved_by: ["approved", "rejected"].includes(stage) || reopened ? user?.id : undefined,
          client_feedback: post.client_feedback || "",
          ...(reopened ? { action: "reopened", note: "Reopened for changes" } : {}),
        });
      }
      toast({ title: `Moved to ${stageLabel(stage)}`, description: post.title || undefined });
      await fetchPlannerData();
    } catch (error) {
      setPosts(previous);
      console.error("Post stage change failed:", error);
      toast({ title: "Could not move post", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  // ?client=<id> (Clients page "Open calendar") opens the calendar for that client.
  const clientParam = searchParams.get("client");
  useEffect(() => {
    if (clientParam && lookups.clientMap[clientParam]) setSelectedClient(clientParam);
  }, [clientParam, lookups.clientMap[clientParam]]);

  // ?stage=approval (Dashboard "Needs attention") opens the list of posts waiting for approval.
  const stageParam = searchParams.get("stage");
  useEffect(() => {
    if (stageParam !== "approval") return;
    setApprovalOnly(true);
    setView("list");
  }, [stageParam]);

  // ?fromRequest=<id> (Client requests "Create content post"): a new post filled in from the request.
  const requestForPostRef = useRef(null);
  const fromRequestId = searchParams.get("fromRequest");
  useEffect(() => {
    if (!fromRequestId || !isAdmin) return;
    let active = true;
    (async () => {
      try {
        const job = await db.entities.JobRequest.get(fromRequestId);
        if (!active) return;
        if (!job) {
          toast({ title: "That request was not found", description: "It may have been removed.", variant: "destructive" });
          return;
        }
        resetPostDrafts();
        requestForPostRef.current = job;
        setDuplicateSource({
          title: job.title || "",
          client_id: job.client_id || "",
          caption: "",
          internal_notes: [job.description, "From the client's request."].filter(Boolean).join("\n\n"),
          workflow_stage: "planned",
          status: "draft",
          publish_date: String(job.deadline || "").slice(0, 10) || todayISO(),
        });
        setEditingPost(null);
        setPresetDate(null);
        setSelectedPostAssets([]);
        setPostDialogOpen(true);
      } catch (error) {
        toast({ title: "Could not open the request", description: error.message || "Please try again.", variant: "destructive" });
      } finally {
        if (active) setSearchParams((current) => { const next = new URLSearchParams(current); next.delete("fromRequest"); return next; }, { replace: true });
      }
    })();
    return () => { active = false; };
  }, [fromRequestId, isAdmin]);

  // Links such as /content-calendar?post=<id> (from My Day and the Dashboard) open that post.
  const linkedPostId = searchParams.get("post");
  useEffect(() => {
    if (!linkedPostId) return;
    let active = true;
    (async () => {
      try {
        const post = await db.entities.SocialPost.get(linkedPostId);
        if (!active) return;
        if (!post) {
          toast({ title: "Post not found", description: "It may have been deleted.", variant: "destructive" });
        } else {
          if (post.publish_date) setMonthDate(new Date(`${post.publish_date.slice(0, 10)}T12:00:00`));
          openEditPost(post);
        }
      } catch (error) {
        toast({ title: "Could not open post", description: error.message || "Please try again.", variant: "destructive" });
      } finally {
        if (active) setSearchParams((current) => { const next = new URLSearchParams(current); next.delete("post"); return next; }, { replace: true });
      }
    })();
    return () => { active = false; };
    // Runs once per linked id; openEditPost is recreated on every render.
  }, [linkedPostId]);

  const handlePostMove = async (postId, newDate) => {
    const post = posts.find((item) => item.id === postId);
    if (!post || post.publish_date === newDate) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate) || Number.isNaN(Date.parse(newDate))) {
      toast({ title: "Invalid publishing date", description: "Choose a valid calendar date.", variant: "destructive" });
      return;
    }
    if (post.status === "published" || post.workflow_stage === "published") {
      toast({ title: "Published post cannot be rescheduled", description: "Published content cannot be moved to another date.", variant: "destructive" });
      return;
    }
    // Same rules as saving: staff cannot move an approved or scheduled post.
    const moveError = postChangeError({ current: post, next: { ...post, publish_date: newDate }, isAdmin });
    if (moveError) {
      toast({ title: "Cannot move this post", description: moveError, variant: "destructive" });
      return;
    }
    // The client approved the old date: moving it sends the post back to them.
    const sendBack = isAdmin && isClientApproved(post);
    if (!(await confirmAction(sendBack
      ? {
        title: `Move “${post.title || "this post"}” to ${formatDate(newDate)}?`,
        description: `The client approved it for ${formatDate(post.publish_date)}. Moving it sends it back to the client for approval.`,
        confirmLabel: "Move and send back",
      }
      : {
        title: `Reschedule “${post.title || "Untitled post"}”?`,
        description: `It moves from ${formatDate(post.publish_date)} to ${formatDate(newDate)}.`,
        confirmLabel: "Reschedule",
      }))) return;
    const patch = sendBack
      ? { publish_date: newDate, ...stagePatch(post, "client_approval") }
      : { publish_date: newDate };
    const previous = posts;
    setPosts((current) => current.map((item) => item.id === postId ? { ...item, ...patch } : item));
    try {
      await db.entities.SocialPost.update(postId, patch);
      if (sendBack) {
        await recordApproval({
          post_id: postId,
          client_id: post.client_id,
          status: "pending",
          action: "sent_back_to_client",
          note: `Publish date moved to ${newDate} after client approval`,
          approved_by: user?.id,
        });
      }
      await fetchPlannerData();
    } catch (error) {
      setPosts(previous);
      console.error("Social post reschedule failed:", error);
      toast({ title: "Could not reschedule post", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  const handlePostDelete = async (post) => {
    if (!isAdmin) {
      toast({ title: "Permission required", description: "Only an administrator can delete a post.", variant: "destructive" });
      return;
    }
    if (!(await confirmAction({
      title: `Delete the post “${post.title || "Untitled post"}”?`,
      description: "The post and its media are removed from the calendar. This cannot be undone.",
      confirmLabel: "Delete post",
      destructive: true,
    }))) return;
    try {
      // Post first: media on a client-approved post cannot be removed while the post exists.
      await db.entities.SocialPost.delete(post.id);
      await Promise.all((assetsByPost[post.id] || []).map((asset) => db.entities.MediaAsset.delete(asset.id)));
      setPostDialogOpen(false);
      setEditingPost(null);
      await fetchPlannerData();
    } catch (error) {
      console.error("Social post delete failed:", error);
      toast({ title: "Could not delete post", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  const handleCampaignSave = async (campaignData) => {
    if (!isAdmin) throw new Error("Only an administrator can create or edit campaigns.");
    if (editingCampaign?.id) await db.entities.Campaign.update(editingCampaign.id, campaignData, { base: editingCampaign });
    else await db.entities.Campaign.create(campaignData);
    setCampaignDialogOpen(false);
    setEditingCampaign(null);
    await fetchPlannerData();
  };

  const saveMonthlyPlan = async (planData, asTemplate) => {
    if (asTemplate) {
      await db.entities.MonthlyPlan.create(planData);
      await fetchPlannerData();
      return;
    }
    if (editingMonthlyPlan?.id) {
      await db.entities.MonthlyPlan.update(editingMonthlyPlan.id, planData, { base: editingMonthlyPlan });
    } else {
      const existing = await db.entities.MonthlyPlan.filter(
        { client_id: planData.client_id, month: planData.month, year: planData.year, is_template: { $ne: true } },
        { limit: 1 },
      );
      const record = existing.items?.[0];
      if (record) await db.entities.MonthlyPlan.update(record.id, planData);
      else await db.entities.MonthlyPlan.create(planData);
    }
    await fetchPlannerData();
  };

  const templates = monthlyPlans.filter((plan) => plan.is_template);
  const visibleCampaigns = selectedCampaign === ALL_CAMPAIGNS
    ? campaigns
    : campaigns.filter((campaign) => campaign.id === selectedCampaign);
  const planForSelectedClient = activePlans.find((plan) => plan.client_id === selectedClient);
  const campaignFilterItems = selectedClient === ALL_CLIENTS
    ? campaigns
    : campaigns.filter((campaign) => campaign.client_id === selectedClient);

  const setMonth = (direction) => setMonthDate((current) => direction > 0 ? addMonths(current, 1) : subMonths(current, 1));
  const stepRange = (direction) => {
    if (view === "week") {
      setMonthDate((current) => new Date(current.getFullYear(), current.getMonth(), current.getDate() + direction * 7));
    } else setMonth(direction);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Agency Monthly Planner"
        description="Plan, create, review, and manage monthly content across clients."
        action={
          <div className="flex flex-wrap gap-2">
            {isAdmin && <Button variant="outline" onClick={() => { setEditingMonthlyPlan(planForSelectedClient || null); setMonthlyPlanOpen(true); }}>
              <FileText className="mr-2 h-4 w-4" /> Monthly Plan
            </Button>}
            {isAdmin && <Button variant="outline" onClick={() => { setEditingCampaign(null); setCampaignDialogOpen(true); }}>
              <Megaphone className="mr-2 h-4 w-4" /> New Campaign
            </Button>}
            <Button onClick={() => openNewPost()}>
              <Plus className="mr-2 h-4 w-4" /> New Post
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <Select value={selectedClient} onValueChange={setSelectedClient}>
          <SelectTrigger className="w-[200px]" aria-label="Filter by client"><SelectValue placeholder="Choose client" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_CLIENTS}>All Clients</SelectItem>
            {lookups.clients.map((client) => (
              <SelectItem key={client.id} value={client.id}>{client.company_name}{client.status === "inactive" ? " · Inactive" : ""}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={selectedCampaign} onValueChange={setSelectedCampaign}>
          <SelectTrigger className="w-[200px]" aria-label="Filter by campaign"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_CAMPAIGNS}>All Campaigns</SelectItem>
            {campaignFilterItems.map((campaign) => <SelectItem key={campaign.id} value={campaign.id}>{campaign.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={assignment} onValueChange={setAssignment}>
          <SelectTrigger className="w-[160px]" aria-label="Filter by assignee"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="mine">Assigned to me</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          size="sm"
          variant={lateOnly ? "destructive" : "outline"}
          aria-pressed={lateOnly}
          onClick={() => setLateOnly((current) => !current)}
        >
          Late{lateCount ? ` (${lateCount})` : ""}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={approvalOnly ? "secondary" : "outline"}
          aria-pressed={approvalOnly}
          onClick={() => setApprovalOnly((current) => !current)}
        >
          Waiting for approval
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={() => stepRange(-1)} aria-label="Previous month or week"><ChevronLeft className="h-4 w-4" /></Button>
          <span className="min-w-[150px] text-center text-sm font-semibold">{format(monthDate, view === "week" ? "'Week of' MMM d, yyyy" : "MMMM yyyy")}</span>
          <Button variant="outline" size="icon" onClick={() => stepRange(1)} aria-label="Next month or week"><ChevronRight className="h-4 w-4" /></Button>
          <Button variant="ghost" size="sm" onClick={() => setMonthDate(new Date())}>Today</Button>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Calendar view">
          <ViewButton active={view === "month"} onClick={() => setView("month")}><CalendarDays className="mr-1.5 h-4 w-4" />Month</ViewButton>
          <ViewButton active={view === "week"} onClick={() => setView("week")}><CalendarDays className="mr-1.5 h-4 w-4" />Week</ViewButton>
          <ViewButton active={view === "list"} onClick={() => setView("list")}><List className="mr-1.5 h-4 w-4" />List</ViewButton>
          <ViewButton active={view === "board"} onClick={() => setView("board")}><Kanban className="mr-1.5 h-4 w-4" />Board</ViewButton>
        </div>
      </div>

      {notReadyPosts.length > 0 && (
        <section aria-label="Posts still being prepared" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <p className="font-medium">{notReadyPosts.length === 1 ? "1 post is" : `${notReadyPosts.length} posts are`} waiting for the client without a caption or an image</p>
          <p className="text-xs">The client sees “This post is still being prepared” and cannot approve it yet. Add the caption and media{isAdmin ? ", or choose “No image needed”" : ""}.</p>
          <ul className="mt-1 flex flex-wrap gap-2">
            {notReadyPosts.map((post) => (
              <li key={post.id}>
                <button type="button" className="min-h-11 rounded-md border border-amber-300 bg-white/70 px-3 text-left text-xs font-medium hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-800 dark:bg-transparent" onClick={() => openEditPost(post)}>
                  Not ready · {post.title || "Untitled post"}{post.publish_date ? ` · ${post.publish_date}` : ""}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2" aria-label="Monthly content summary">
        <div className="flex items-center gap-x-4 gap-y-1 overflow-x-auto max-sm:flex-wrap">
          {stats.map((stat) => <SummaryStat key={stat.label} {...stat} />)}
          {selectedClient !== ALL_CLIENTS && selectedClientRecord && (
            <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              {selectedClientRecord.logo_url
                ? <StoredImage src={selectedClientRecord.logo_url} alt="" className="h-6 w-6 rounded-full object-cover" />
                : <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-100 font-semibold text-emerald-900">{selectedClientRecord.company_name?.[0] || "C"}</span>}
              <span>{selectedClientRecord.status || "active"}</span>
              {selectedClientRecord.account_manager_id && <span>· {lookups.userMap[selectedClientRecord.account_manager_id]?.full_name || "Account manager assigned"}</span>}
            </span>
          )}
        </div>
        {(platformProgress.length > 0 || platformsInUse.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {platformProgress.length > 0
              ? platformProgress.map((item) => {
                const done = item.target !== null && item.count >= item.target;
                return (
                  <span key={item.platform} className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${done ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100" : "border-border text-foreground"}`}>
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: PLATFORM_MAP[item.platform]?.color || "#6B7280" }} />
                    {item.label} {item.count}{item.target !== null ? `/${item.target}` : ""}
                  </span>
                );
              })
              : platformsInUse.map((platform) => (
                <span key={platform.value} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: platform.color }} />
                  {platform.label}
                </span>
              ))}
          </div>
        )}
      </section>

      {loading ? (
        <div className="rounded-xl border border-border bg-card py-20 text-center text-sm text-muted-foreground">Loading planner…</div>
      ) : loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-100">
          <span>Planner data could not be loaded: {loadError}</span>
          <Button variant="outline" size="sm" onClick={fetchPlannerData}>Try again</Button>
        </div>
      ) : view === "board" ? (
        <BoardView
          posts={filteredPosts}
          isAdmin={isAdmin}
          clientMap={lookups.clientMap}
          onMove={changePostStage}
          onOpen={openEditPost}
        />
      ) : view === "list" ? (
        <>
        {/* Phones: one card per post instead of a wide table. */}
        <ul className="grid gap-2 md:hidden" aria-label="Posts">
          {filteredPosts.map((post) => {
            const stage = postStage(post);
            const important = importantDatesByDay[post.publish_date?.slice(0, 10)] || [];
            return (
              <li key={post.id}>
                <button
                  type="button"
                  onClick={() => openEditPost(post)}
                  className="w-full rounded-xl border border-border bg-card p-3 text-left hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-medium break-words">{post.title || "Untitled post"}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      <LateBadge reason={post.late} />
                      <span className={`rounded-full px-2 py-0.5 text-xs capitalize ${workflowBadgeClass(stage)}`}>{stage.replaceAll("_", " ")}</span>
                    </span>
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {formatDate(post.publish_date)}{post.publish_time ? ` · ${post.publish_time}` : ""}
                    {important.length > 0 && <span className="text-amber-700 dark:text-amber-300"> · ★ {important.join(", ")}</span>}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground break-words">
                    {postPlatforms(post).map((value) => PLATFORM_MAP[value]?.label || value).join(", ")}
                    {lookups.clientMap[post.client_id]?.company_name ? ` · ${lookups.clientMap[post.client_id].company_name}` : ""}
                  </span>
                  {(campaignMap[post.campaign_id]?.name || post.assigned_to_name) && (
                    <span className="mt-1 block text-xs text-muted-foreground break-words">
                      {[campaignMap[post.campaign_id]?.name, post.assigned_to_name].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
          {filteredPosts.length === 0 && <li className="rounded-xl border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">No planned posts in this period. Tap New Post to start.</li>}
        </ul>
        <div className="hidden overflow-x-auto rounded-xl border border-border bg-card md:block">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-emerald-50/70 text-left text-xs text-emerald-950 dark:bg-emerald-950/30 dark:text-emerald-100">
              <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Post</th><th className="px-4 py-3">Client</th><th className="px-4 py-3">Platform</th><th className="px-4 py-3">Campaign</th><th className="px-4 py-3">Assignee</th><th className="px-4 py-3">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredPosts.map((post) => {
                const stage = postStage(post);
                return <tr key={post.id} className="hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20">
                  <td className="px-4 py-3">{formatDate(post.publish_date)}{post.publish_time && <span className="ml-1 text-xs text-muted-foreground">{post.publish_time}</span>}</td>
                  <td className="px-4 py-3 font-medium"><button type="button" className="text-left hover:text-primary focus-visible:outline-none focus-visible:underline" onClick={() => openEditPost(post)}>{post.title || "Untitled post"}</button></td>
                  <td className="px-4 py-3">{lookups.clientMap[post.client_id]?.company_name || "—"}</td>
                  <td className="px-4 py-3">{postPlatforms(post).map((value) => PLATFORM_MAP[value]?.label || value).join(", ")}</td>
                  <td className="px-4 py-3">{campaignMap[post.campaign_id]?.name || "—"}</td>
                  <td className="px-4 py-3">{post.assigned_to_name || "—"}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1">
                      <span className={`rounded-full px-2 py-1 text-xs capitalize ${workflowBadgeClass(stage)}`}>{stage.replaceAll("_", " ")}</span>
                      <LateBadge reason={post.late} />
                    </span>
                  </td>
                </tr>;
              })}
              {filteredPosts.length === 0 && <tr><td colSpan={7} className="px-4 py-12 text-center text-muted-foreground">No planned posts in this period. Create a post or click a calendar date to start.</td></tr>}
            </tbody>
          </table>
        </div>
        </>
      ) : (
        <CalendarGrid
          monthDate={monthDate}
          posts={filteredPosts}
          campaigns={visibleCampaigns}
          importantDates={importantDatesByDay}
          onShowDay={(date, dayPosts) => setDayList({ date, posts: dayPosts })}
          view={view}
          onDayClick={openNewPost}
          onPostClick={openEditPost}
          onPostMove={handlePostMove}
          onCampaignClick={isAdmin ? openCampaign : undefined}
        />
      )}

      {selectedClient === ALL_CLIENTS && (
        <p className="text-xs text-muted-foreground">All Clients shows posts and campaigns available to your account.</p>
      )}

      {postDialogOpen && (
        <PostDialog
          open={postDialogOpen}
          onOpenChange={(nextOpen) => {
            setPostDialogOpen(nextOpen);
            if (!nextOpen) {
              setEditingPost(null);
              setPresetDate(null);
              setSelectedPostAssets([]);
              setDuplicateSource(null);
            }
          }}
          post={editingPost}
          currentUserId={user?.id}
          initialValues={duplicateSource}
          defaultTimezone={workspaceTimezone}
          onDuplicate={openDuplicatePost}
          presetDate={presetDate}
          clientId={selectedClient === ALL_CLIENTS ? "" : selectedClient}
          clientName={selectedClientRecord?.company_name}
          clients={selectedClientRecord ? [selectedClientRecord] : lookups.clients}
          users={lookups.users}
          campaigns={campaigns}
          assets={selectedPostAssets}
          workflowStages={POST_STAGES}
          isAdmin={isAdmin}
          onSave={handlePostSave}
          onDelete={isAdmin ? handlePostDelete : undefined}
        />
      )}

      {campaignDialogOpen && (
        <CampaignDialog
          open={campaignDialogOpen}
          onOpenChange={(nextOpen) => {
            setCampaignDialogOpen(nextOpen);
            if (!nextOpen) setEditingCampaign(null);
          }}
          campaign={editingCampaign}
          clientId={selectedClient === ALL_CLIENTS ? "" : selectedClient}
          clients={selectedClientRecord ? [selectedClientRecord] : lookups.clients}
          monthlyPlans={monthlyPlans}
          relatedPosts={campaignPosts}
          onViewPost={openCampaignPost}
          onSave={handleCampaignSave}
        />
      )}

      {monthlyPlanOpen && (
        <MonthlyPlanDialog
          open={monthlyPlanOpen}
          onOpenChange={setMonthlyPlanOpen}
          client={selectedClientRecord}
          clients={lookups.clients}
          allowClientSelection={selectedClient === ALL_CLIENTS}
          users={lookups.users}
          campaigns={campaigns}
          monthDate={monthDate}
          plan={editingMonthlyPlan}
          templates={templates}
          onSave={saveMonthlyPlan}
          onLoadPreviousPlan={loadPreviousPlan}
          onGenerate={isAdmin ? startGenerate : undefined}
          getUndoableBatch={isAdmin ? getUndoableBatch : undefined}
          onUndoBatch={isAdmin ? undoBatch : undefined}
        />
      )}

      {generateConfig && (
        <GeneratePostsDialog
          open={Boolean(generateConfig)}
          onOpenChange={(nextOpen) => { if (!nextOpen) setGenerateConfig(null); }}
          client={generateConfig.client}
          year={generateConfig.year}
          month={generateConfig.month}
          platformTargets={generateConfig.platformTargets}
          importantDates={generateConfig.importantDates}
          users={lookups.users}
          defaultTimezone={workspaceTimezone}
          currentUserId={user?.id}
          loadExistingPosts={() => loadMonthPostsForClient(generateConfig.client.id, generateConfig.year, generateConfig.month)}
          onCreate={createGeneratedPosts}
        />
      )}

      {dayList && (
        <DayPostsDialog
          open={Boolean(dayList)}
          onOpenChange={(nextOpen) => { if (!nextOpen) setDayList(null); }}
          date={dayList.date}
          posts={dayList.posts}
          importantDates={importantDatesByDay[dayList.date] || []}
          clientMap={lookups.clientMap}
          onPostClick={(post) => { setDayList(null); openEditPost(post); }}
          onAddPost={(date) => { setDayList(null); openNewPost(date); }}
        />
      )}
    </div>
  );
}
