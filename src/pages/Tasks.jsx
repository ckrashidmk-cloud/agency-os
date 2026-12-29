import { db } from "@/lib/dataClient";
import { confirmAction } from "@/components/ConfirmDialog";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { Skeleton } from "@/components/ui/skeleton";
import TaskKanban from "@/components/tasks/TaskKanban";
import TaskDialog from "@/components/tasks/TaskDialog";
import TaskDetailsSheet from "@/components/tasks/TaskDetailsSheet";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NeedsClientBadge, TaskClientPicker } from "@/components/tasks/NeedsClient";
import { projectConflict, taskClientId, taskNeedsClient } from "@/lib/taskClient";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Clock3,
  FilterX,
  List,
  ListTodo,
  Pencil,
  Plus,
  Search,
  Kanban,
  Trash2,
  SlidersHorizontal,
  UserRoundX,
  X,
} from "lucide-react";
import { formatDate, addDaysISO, isBeforeToday, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/ui/use-toast";
import { remoteWorkService } from "@/lib/remoteWorkService";
import { customerPortalService } from "@/lib/customerPortalService";
import { clientRequestService, taskFromRequest } from "@/lib/clientRequests";
import PasteFromWhatsAppDialog from "@/components/requests/PasteFromWhatsAppDialog";
import { ClipboardPaste } from "lucide-react";
import CategoryBar from "@/components/tasks/CategoryBar";
import SendBackDialog from "@/components/tasks/SendBackDialog";
import {
  ALL_CATEGORIES, NO_CATEGORY, STAGE_LABELS, canApproveTask, categoryChips, categoryOptions, inCategory, moveNeedsReason, stageMoveBlock,
} from "@/lib/taskApproval";


const ALL = "__all__";
const PRIORITY_ORDER = { urgent: 0, high: 1, medium: 2, low: 3 };
const LIST_LABELS = {
  tasks: "Tasks",
  workflows: "Workflows",
  stages: "Workflow stages",
  availability: "Staff availability",
  jobs: "Customer jobs",
  deliveries: "Customer deliveries",
};
const DEFAULT_FILTERS = { search: "", category: ALL_CATEGORIES, status: "all", priority: "all", client: ALL, project: ALL, assignee: ALL, remoteStaff: "all", due: "all" };
const STATUS_OPTIONS = [["todo", "To Do"], ["in_progress", "In Progress"], ["review", "Review"], ["done", "Done"], ["blocked", "Blocked"]];
const PRIORITY_OPTIONS = [["urgent", "Urgent"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]];
const DUE_OPTIONS = [["overdue", "Overdue"], ["today", "Due today"], ["next_7_days", "Next 7 days"], ["no_date", "No due date"]];
const SUMMARY_LABELS = { in_progress: "In Progress", done: "Completed", overdue: "Overdue", needs_client: "Needs client" };
// Filters behind the "Filters" button; Search, Assignee and Client stay visible.
const MORE_FILTER_KEYS = ["status", "priority", "project", "remoteStaff", "due"];
// Board or List, remembered on this device.
export const TASK_VIEW_KEY = "agency-os.tasks.view";
function readSavedView() {
  try {
    return window.localStorage.getItem(TASK_VIEW_KEY) === "list" ? "list" : "kanban";
  } catch {
    return "kanban";
  }
}

function StatPill({ label, value, color, icon: Icon, active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex min-h-11 shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-sm transition-colors hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600",
        color,
        active && "ring-2 ring-emerald-600 ring-offset-1 ring-offset-background",
      )}
    >
      <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
      <span className="text-base font-bold leading-none">{value}</span>
      <span className="whitespace-nowrap text-xs opacity-90">{label}</span>
    </button>
  );
}

function initials(user) {
  return (user?.full_name || user?.email || "?")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function readArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function SortableHeading({ label, field, sort, onSort, className = "" }) {
  const active = sort.field === field;
  const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" className={`px-3 py-3 text-left ${className}`}>
      <button type="button" onClick={() => onSort(field)} className="inline-flex items-center gap-1.5 font-semibold hover:text-emerald-800 focus-visible:outline-none focus-visible:underline dark:hover:text-emerald-300">
        {label}<Icon className="h-3.5 w-3.5" />
      </button>
    </th>
  );
}

export default function Tasks() {
  const { user } = useAuth();
  const lookups = useLookups();
  const { toast } = useToast();
  const [tasks, setTasks] = useState([]);
  const [remoteAvailability, setRemoteAvailability] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [stages, setStages] = useState([]);
  const [customerJobs, setCustomerJobs] = useState([]);
  const [customerDeliveries, setCustomerDeliveries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [loadFailures, setLoadFailures] = useState([]);
  const [retrying, setRetrying] = useState(false);
  const [view, setViewState] = useState(readSavedView);
  const setView = (next) => {
    setViewState(next);
    try { window.localStorage.setItem(TASK_VIEW_KEY, next); } catch { /* private mode: not remembered */ }
  };
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  // Values a new task starts with, for example the client from a Clients page link. Not an existing task.
  const [newTaskDefaults, setNewTaskDefaults] = useState(null);
  const [requestComments, setRequestComments] = useState([]);
  const [portalStatuses, setPortalStatuses] = useState(null);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  // Goes up after every saved move, so the open task's stage history reads the database again.
  const [stageSaves, setStageSaves] = useState(0);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dashboardFilter, setDashboardFilter] = useState("all");
  const [sort, setSort] = useState({ field: "deadline", direction: "asc" });
  const [savingTaskIds, setSavingTaskIds] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkClient, setBulkClient] = useState("");
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkReport, setBulkReport] = useState(null);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const uploadedFileUrls = useRef(new Map());
  const isAdmin = user?.role === "admin";
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  // Links from the Dashboard open the page filtered, for example ?filter=overdue&assignee=me.
  useEffect(() => {
    const filter = searchParams.get("filter");
    const assignee = searchParams.get("assignee");
    if (["overdue", "needs_client", "in_progress", "done"].includes(filter)) setDashboardFilter(filter);
    if (assignee) setFilters((current) => ({ ...current, assignee: assignee === "me" ? (user?.id || ALL) : assignee }));
  }, [searchParams, user?.id]);

  const load = useCallback(async () => {
    setRetrying(true);
    try {
      const { values, failed } = await loadSettled({
        tasks: { label: LIST_LABELS.tasks, load: () => db.entities.Task.list("-created_date", 1000) },
        workflows: { label: LIST_LABELS.workflows, load: () => db.entities.Workflow.list("-created_date", 200) },
        stages: { label: LIST_LABELS.stages, load: () => db.entities.WorkflowStage.list("order_index", 1000) },
        availability: { label: LIST_LABELS.availability, load: () => remoteWorkService.listAvailability() },
        jobs: { label: LIST_LABELS.jobs, load: () => db.entities.JobRequest.list("-created_date", 1000) },
        deliveries: { label: LIST_LABELS.deliveries, load: () => db.entities.JobDelivery.list("-created_date", 1000) },
        // Best effort: without them the task shows no client comments, and delivery assumes a portal.
        comments: { label: "Client comments", load: async () => { try { return await db.entities.RequestComment.list("created_date", 2000); } catch { return []; } } },
        portal: { label: "Portal status", load: async () => { try { return await clientRequestService.portalStatuses(); } catch { return null; } } },
      });
      // Only replace lists that loaded; a failed retry keeps what is already on screen.
      const asList = (value) => (Array.isArray(value) ? value : []);
      if ("tasks" in values) { setTasks(asList(values.tasks)); setTasksLoaded(true); }
      if ("workflows" in values) setWorkflows(asList(values.workflows));
      if ("stages" in values) setStages(asList(values.stages));
      if ("availability" in values) setRemoteAvailability(asList(values.availability));
      if ("jobs" in values) setCustomerJobs(asList(values.jobs));
      if ("deliveries" in values) setCustomerDeliveries(asList(values.deliveries));
      if ("comments" in values) setRequestComments(asList(values.comments));
      if ("portal" in values && values.portal && typeof values.portal === "object") setPortalStatuses(values.portal);
      setLoadFailures(failed);
    } finally {
      setRetrying(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Tasks never loaded: show the full error, never an empty "No tasks yet".
  const tasksUnavailable = !tasksLoaded && loadFailures.includes(LIST_LABELS.tasks);
  const workflowsUnavailable = loadFailures.includes(LIST_LABELS.workflows) || loadFailures.includes(LIST_LABELS.stages);
  const customerJobsUnavailable = loadFailures.includes(LIST_LABELS.jobs);

  const managedMemberIds = useMemo(
    () => lookups.users.filter((member) => member.id !== user?.id && member.status === "active").map((member) => member.id),
    [lookups.users, user?.id],
  );
  const canManageTeamTasks = isAdmin || managedMemberIds.length > 0;
  const isTeamTask = useCallback((task) => managedMemberIds.includes(task.assigned_to), [managedMemberIds]);
  // Reviewers see the tasks they review, and may only move them (approve, send
  // back, reopen); everything else on the task stays with the assignee's team.
  const isReviewer = useCallback((task) => Boolean(user?.id) && task.reviewer_id === user.id, [user?.id]);
  const canManageTask = useCallback((task) => isAdmin || task.assigned_to === user?.id || isTeamTask(task), [isAdmin, user?.id, isTeamTask]);
  const canMoveTask = useCallback((task) => canManageTask(task) || isReviewer(task), [canManageTask, isReviewer]);
  const remoteStaffIds = useMemo(
    () => new Set(remoteAvailability.filter((record) => ["remote", "hybrid"].includes(record.work_arrangement)).map((record) => record.staff_id)),
    [remoteAvailability],
  );
  const accessibleTasks = useMemo(
    () => tasks.filter((task) => isAdmin || task.assigned_to === user?.id || isTeamTask(task) || isReviewer(task)),
    [tasks, isAdmin, user?.id, isTeamTask, isReviewer],
  );
  // "yyyy-MM-dd" in the workspace timezone; deadlines compare as date strings.
  const today = todayISO();
  const counts = useMemo(() => ({
    total: accessibleTasks.length,
    inProgress: accessibleTasks.filter((task) => task.status === "in_progress").length,
    completed: accessibleTasks.filter((task) => task.status === "done").length,
    overdue: accessibleTasks.filter((task) => isBeforeToday(task.deadline, today) && task.status !== "done").length,
    needsClient: accessibleTasks.filter((task) => taskNeedsClient(task, lookups.projectMap)).length,
  }), [accessibleTasks, today, lookups.projectMap]);

  const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }));
  const clearFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setDashboardFilter("all");
  };
  const moreFilterCount = MORE_FILTER_KEYS.filter((key) => filters[key] !== DEFAULT_FILTERS[key]).length;

  // Every filter but the category: the category chips count within these, so a
  // chip's number is what clicking it shows (pending ones).
  const otherFilteredTasks = useMemo(() => {
    const query = filters.search.trim().toLowerCase();
    return accessibleTasks.filter((task) => {
      const project = lookups.projectMap[task.project_id];
      const clientId = taskClientId(task, lookups.projectMap);
      const client = lookups.clientMap[clientId];
      const text = [task.title, task.description, project?.name, client?.company_name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const due = task.deadline ? String(task.deadline).slice(0, 10) : "";
      const over = Boolean(due) && due < today && task.status !== "done";
      if (query && !text.includes(query)) return false;
      if (filters.status !== "all" && task.status !== filters.status) return false;
      if (filters.priority !== "all" && task.priority !== filters.priority) return false;
      if (filters.client !== ALL && clientId !== filters.client) return false;
      if (filters.project !== ALL && task.project_id !== filters.project) return false;
      if (filters.assignee === "__unassigned__" && task.assigned_to) return false;
      if (filters.assignee !== ALL && filters.assignee !== "__unassigned__" && task.assigned_to !== filters.assignee) return false;
      if (filters.remoteStaff === "remote" && !remoteStaffIds.has(task.assigned_to)) return false;
      if (filters.due === "overdue" && !over) return false;
      if (filters.due === "today" && due !== today) return false;
      if (filters.due === "next_7_days" && (!due || due < today || due > addDaysISO(today, 7))) return false;
      if (filters.due === "no_date" && due) return false;
      if (dashboardFilter === "in_progress" && task.status !== "in_progress") return false;
      if (dashboardFilter === "done" && task.status !== "done") return false;
      if (dashboardFilter === "overdue" && !over) return false;
      if (dashboardFilter === "needs_client" && !taskNeedsClient(task, lookups.projectMap)) return false;
      return true;
    });
  }, [accessibleTasks, filters.search, filters.status, filters.priority, filters.client, filters.project, filters.assignee, filters.remoteStaff, filters.due, dashboardFilter, lookups.projectMap, lookups.clientMap, today, remoteStaffIds]);

  const filteredTasks = useMemo(
    () => otherFilteredTasks
      .filter((task) => inCategory(task, filters.category))
      .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)),
    [otherFilteredTasks, filters.category],
  );
  const chips = useMemo(() => categoryChips(otherFilteredTasks, today), [otherFilteredTasks, today]);
  const pendingInView = useMemo(() => otherFilteredTasks.filter((task) => task.status !== "done").length, [otherFilteredTasks]);
  const categoryList = useMemo(() => categoryOptions(accessibleTasks), [accessibleTasks]);

  // Who may move a task where; the database enforces the same rules.
  const moveBlock = useCallback((task, to) => stageMoveBlock(task, to, user, lookups.userMap), [user, lookups.userMap]);
  const canApprove = useCallback((task) => canApproveTask(task, user, lookups.userMap), [user, lookups.userMap]);
  const dialogStatusBlock = useCallback((task, to) => {
    if (!task) return to === "done" && !isAdmin ? "A new task cannot start as Done. Send it to Review for approval." : "";
    return moveBlock(task, to) || (moveNeedsReason(task, to, user) ? "Use Send back on the board, so you can give a reason." : "");
  }, [isAdmin, moveBlock, user]);
  const [sendBack, setSendBack] = useState(null);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) || null;

  // ?task=<id> (from a notification) opens that task once the list has loaded.
  // A task this person cannot see is not in the list, so nothing opens and they are told.
  const [linkMissing, setLinkMissing] = useState(false);
  useEffect(() => {
    const linkedTask = searchParams.get("task");
    if (!linkedTask || !tasksLoaded) return;
    if (tasks.some((task) => task.id === linkedTask)) {
      setSelectedTaskId(linkedTask);
      setLinkMissing(false);
    } else {
      setLinkMissing(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete("task");
    setSearchParams(next, { replace: true });
  }, [searchParams, tasksLoaded]);  
  // A task made from a request belongs to it; otherwise the request linked to the task's project.
  const jobForTask = (task) => (task?.job_request_id && customerJobs.find((job) => job.id === task.job_request_id))
    || (task?.project_id && customerJobs.find((job) => job.project_id === task.project_id)) || null;
  const selectedCustomerJob = jobForTask(selectedTask);
  const selectedJobDeliveries = customerDeliveries.filter((delivery) => delivery.job_id === selectedCustomerJob?.id);

  const publishCustomerDelivery = async (task, deliveryDraft) => {
    if (customerJobsUnavailable) {
      toast({ title: "Customer jobs could not be loaded", description: "Retry loading the page before publishing a delivery.", variant: "destructive" });
      return false;
    }
    const job = jobForTask(task);
    if (!job) {
      toast({ title: "No customer job is linked", description: "Link the customer request to this task's project before publishing a delivery.", variant: "destructive" });
      return false;
    }
    if (!canManageTask(task)) {
      toast({ title: "You cannot publish this delivery", description: "Only an administrator or authorized task assignee can publish customer files.", variant: "destructive" });
      return false;
    }
    try {
      const files = [];
      for (const file of deliveryDraft.files) {
        files.push(await customerPortalService.uploadPrivateFile(file, job.id, user.id));
      }
      const delivery = await db.entities.JobDelivery.create({
        client_id: job.client_id,
        job_id: job.id,
        task_id: task.id,
        title: deliveryDraft.title,
        description: deliveryDraft.description,
        files,
        created_by: user.id,
      });
      await db.entities.JobRequest.update(job.id, {
        status: "delivered",
        last_delivery_id: delivery.id,
        delivered_at: new Date().toISOString(),
      });
      await load();
      toast({ title: "Customer delivery published" });
      return true;
    } catch (error) {
      toast({ title: "Could not publish customer delivery", description: error.message || "Please retry.", variant: "destructive" });
      return false;
    }
  };
  const availableProjects = useMemo(
    () => filters.client === ALL ? lookups.projects : lookups.projects.filter((project) => project.client_id === filters.client),
    [filters.client, lookups.projects],
  );

  const appendActivity = (task, message) => {
    const activity = readArray(task?.activity_json);
    return [
      ...activity,
      {
        id: crypto.randomUUID(),
        message,
        actor_id: user?.id,
        actor_name: user?.full_name || user?.email || "Team member",
        created_at: new Date().toISOString(),
      },
    ];
  };

  const openNew = () => {
    setEditing(null);
    setNewTaskDefaults(null);
    setDialogOpen(true);
  };

  // ?new=1[&client=<id>] (Clients page, the phone + button) opens New Task. Staff who cannot
  // create team tasks get My Day's quick add instead, with the same client.
  useEffect(() => {
    if (searchParams.get("new") !== "1" || !lookups.loaded) return;
    const clientId = searchParams.get("client") || "";
    if (canManageTeamTasks) {
      setEditing(null);
      setNewTaskDefaults(clientId && lookups.clientMap[clientId] ? { client_id: clientId } : null);
      setDialogOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete("new");
      next.delete("client");
      setSearchParams(next, { replace: true });
    } else {
      navigate(`/my-day?quickadd=1${clientId ? `&client=${encodeURIComponent(clientId)}` : ""}`, { replace: true });
    }
  }, [searchParams, lookups.loaded, canManageTeamTasks]);
  // ?fromRequest=<id> (Client requests "Create task"): the normal task form, filled in from the request.
  useEffect(() => {
    const jobId = searchParams.get("fromRequest");
    if (!jobId || !lookups.loaded || !tasksLoaded) return;
    const next = new URLSearchParams(searchParams);
    next.delete("fromRequest");
    setSearchParams(next, { replace: true });
    const job = customerJobs.find((item) => item.id === jobId);
    if (!isAdmin || !job) {
      toast({ title: "That request could not be opened", description: "It may have been removed, or only an admin can make its task.", variant: "destructive" });
      return;
    }
    const existingTask = tasks.find((task) => task.job_request_id === jobId);
    if (existingTask) {
      toast({ title: "This request already has a task", description: existingTask.title });
      setSelectedTaskId(existingTask.id);
      return;
    }
    setEditing(null);
    setNewTaskDefaults(taskFromRequest(job, lookups.clientMap[job.client_id], lookups.users || []));
    setDialogOpen(true);
  }, [searchParams, lookups.loaded, tasksLoaded]);

  const openEdit = (task) => {
    setEditing(task);
    setDialogOpen(true);
  };

  // Staff only receive the clients they can access, so lookups.clients is already limited for them.
  const clientCheck = (task, clientId) => {
    if (!canManageTask(task)) return "You can only change tasks assigned to you or your direct reports.";
    if (!lookups.clientMap[clientId]) return "You can only choose clients you can access.";
    if (projectConflict(task, clientId, lookups.projectMap)) return "Its project belongs to a different client.";
    return "";
  };

  /** Sets only client_id (and clears the quick-add client note). */
  const saveTaskClient = async (task, clientId) => {
    const changes = { client_id: clientId, client_note: "" };
    const result = await db.entities.Task.update(task.id, changes);
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...(result && typeof result === "object" ? result : {}), ...changes } : item));
  };

  const setTaskClient = async (task, clientId) => {
    const problem = clientCheck(task, clientId);
    if (problem) {
      toast({ title: "Client not set", description: problem, variant: "destructive" });
      return false;
    }
    try {
      await saveTaskClient(task, clientId);
      toast({ title: "Client set", description: `${task.title} → ${lookups.clientMap[clientId]?.company_name || "client"}` });
      return true;
    } catch (error) {
      console.error("Setting task client failed:", error);
      toast({ title: "Could not set the client", description: error.message || "Please try again.", variant: "destructive" });
      return false;
    }
  };

  const selectedTasks = tasks.filter((task) => selectedIds.includes(task.id));
  // skipped: the project belongs to another client (never changed).
  // replacing: already has a different client; left out unless "Replace existing clients too" is ticked.
  const bulkPlan = { change: [], skipped: [], replacing: [] };
  for (const task of selectedTasks) {
    if (bulkClient && clientCheck(task, bulkClient)) bulkPlan.skipped.push(task);
    else if (bulkClient && task.client_id && task.client_id !== bulkClient) bulkPlan.replacing.push(task);
    else bulkPlan.change.push(task);
  }
  if (replaceExisting) bulkPlan.change.push(...bulkPlan.replacing);
  const leftOut = replaceExisting ? [] : bulkPlan.replacing;
  const toggleSelected = (taskId, checked) => setSelectedIds((current) => (
    checked ? [...new Set([...current, taskId])] : current.filter((id) => id !== taskId)
  ));

  const runBulkSetClient = async () => {
    if (!bulkClient || bulkSaving) return;
    setBulkSaving(true);
    const { change, skipped } = bulkPlan;
    const kept = leftOut;
    const results = await Promise.allSettled(change.map((task) => saveTaskClient(task, bulkClient)));
    const failed = [];
    let changed = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") changed += 1;
      else {
        console.error("Setting task client failed:", result.reason);
        failed.push({ task: change[index], message: result.reason?.message || "Could not save." });
      }
    });
    // Keep the failed ones selected so they can be retried.
    setSelectedIds(failed.map(({ task }) => task.id));
    setBulkReport({ changed, failed, skipped, kept, clientName: lookups.clientMap[bulkClient]?.company_name || "the client" });
    setBulkConfirmOpen(false);
    setBulkSaving(false);
    toast({
      title: failed.length ? "Some tasks were not changed" : "Client set",
      description: `${changed} changed${failed.length ? `, ${failed.length} failed` : ""}${skipped.length + kept.length ? `, ${skipped.length + kept.length} skipped` : ""}.`,
      variant: failed.length ? "destructive" : undefined,
    });
  };

  const handleSave = async (formData, files = [], taskId = "") => {
    if (!isAdmin && !managedMemberIds.length && !taskId) throw new Error("Only administrators and staff managers can create team tasks.");
    const existing = tasks.find((task) => task.id === taskId) || editing;
    if (existing && !canManageTask(existing)) {
      throw new Error("You can only edit tasks assigned to you or your direct reports.");
    }
    if (!isAdmin && !existing && !managedMemberIds.includes(formData.assigned_to)) {
      throw new Error("Managers must assign new tasks to one of their direct reports.");
    }
    if (!isAdmin && existing && ![user?.id, ...managedMemberIds].includes(formData.assigned_to)) {
      throw new Error("You can only assign tasks to yourself or your direct reports.");
    }
    if (!isAdmin && formData.reviewer_id && ![user?.id, ...managedMemberIds].includes(formData.reviewer_id)) {
      throw new Error("You can only assign reviewers to yourself or your direct reports.");
    }
    if (!isAdmin && formData.client_id && formData.client_id !== existing?.client_id
      && !lookups.clientMap[formData.client_id]) {
      throw new Error("You can only choose clients you can access.");
    }
    if (formData.client_id && existing?.client_note) formData = { ...formData, client_note: "" };
    if (workflowsUnavailable) {
      // Without the workflow lists the dialog cannot show the real choice; keep what is stored.
      formData = { ...formData };
      if (existing) {
        formData.workflow_id = existing.workflow_id;
        formData.workflow_stage_id = existing.workflow_stage_id;
      } else {
        delete formData.workflow_id;
        delete formData.workflow_stage_id;
      }
    }
    const wasCreated = !existing;
    // A new task from a client's request carries the link and the request's files.
    const fromRequest = !existing && newTaskDefaults?.job_request_id ? newTaskDefaults : null;
    if (fromRequest) formData = { ...formData, job_request_id: fromRequest.job_request_id, request_files: fromRequest.request_files || [] };
    const activity = appendActivity(existing, wasCreated ? "Task created" : "Task details updated");
    let savedTask;
    try {
      savedTask = existing?.id
        // Only the fields changed in the form, on top of the latest copy; the activity
        // line is added to the latest log, so two people editing never wipe each other's.
        ? await db.entities.Task.update(existing.id, formData, {
          base: existing,
          computed: { activity_json: (latest) => JSON.stringify(appendActivity(latest, "Task details updated")) },
        })
        : await db.entities.Task.create({
          ...formData,
          created_by: user?.id,
          activity_json: JSON.stringify(activity),
          comments_json: "[]",
        });
    } catch (error) {
      console.error("Task save failed:", error);
      if (fromRequest && (error?.code === "23505" || /one_task_per_request|duplicate key/i.test(error?.message || ""))) {
        throw new Error("This request already has a task (perhaps made in another tab). Close this form and open the request again.");
      }
      throw error;
    }
    if (fromRequest) {
      try {
        await clientRequestService.linkTask(fromRequest.job_request_id);
        setCustomerJobs((current) => current.map((job) => (job.id === fromRequest.job_request_id && ["submitted", "quoted", "quote_declined"].includes(job.status) ? { ...job, status: "in_progress" } : job)));
      } catch (error) {
        toast({ title: "Task made, but the request was not updated", description: error.message || "Open Client requests and try again.", variant: "destructive" });
      }
    }
    const id = savedTask?.id || existing?.id;
    if (!id) throw new Error("The saved task did not return an ID. Please refresh before retrying.");
    const attachments = readArray(formData.attachments_json);
    try {
      for (const file of files) {
        const fileKey = `${id}:${file.name}:${file.size}:${file.lastModified}`;
        let fileUrl = uploadedFileUrls.current.get(fileKey);
        if (!fileUrl) {
          const result = await db.integrations.Core.UploadFile(file, { entity: "Task", recordId: id });
          if (!result?.file_url) throw new Error(`Upload did not return a URL for ${file.name}.`);
          fileUrl = result.file_url;
          uploadedFileUrls.current.set(fileKey, fileUrl);
        }
        if (!attachments.some((attachment) => attachment.url === fileUrl)) {
          attachments.push({
            id: crypto.randomUUID(),
            name: file.name,
            url: fileUrl,
            file_size: file.size,
            content_type: file.type,
          });
        }
        await db.entities.Task.update(id, { attachments_json: JSON.stringify(attachments) });
        uploadedFileUrls.current.delete(fileKey);
      }
    } catch (error) {
      error.persistedTaskId = id;
      error.persistedAttachments = attachments;
      const partiallySavedTask = { ...(savedTask || {}), ...formData, id, attachments_json: JSON.stringify(attachments), activity_json: JSON.stringify(activity) };
      setTasks((current) => current.some((task) => task.id === id)
        ? current.map((task) => task.id === id ? { ...task, ...partiallySavedTask } : task)
        : [partiallySavedTask, ...current]);
      throw error;
    }
    const resultTask = {
      ...(savedTask || {}),
      ...formData,
      id,
      attachments_json: JSON.stringify(attachments),
      activity_json: JSON.stringify(activity),
    };
    setTasks((current) => existing?.id
      ? current.map((task) => task.id === id ? { ...task, ...resultTask } : task)
      : [resultTask, ...current]);
    toast({ title: wasCreated ? "Task created" : "Task updated", description: wasCreated ? "The new task is ready." : "Your task changes were saved." });
    return resultTask;
  };

  const updateTask = async (task, changes, message) => {
    const onlyMoving = Object.keys(changes).every((field) => field === "status" || field === "stage_note");
    if (!(onlyMoving ? canMoveTask(task) : canManageTask(task))) {
      toast({ title: "Permission required", description: "You can only change tasks assigned to you or your direct reports.", variant: "destructive" });
      return false;
    }
    if (savingTaskIds.includes(task.id)) return false;
    setSavingTaskIds((current) => [...current, task.id]);
    const previous = task;
    const activity = appendActivity(task, message);
    const updated = { ...task, ...changes, activity_json: JSON.stringify(activity) };
    setTasks((current) => current.map((item) => item.id === task.id ? updated : item));
    try {
      const result = await db.entities.Task.update(task.id, { ...changes, activity_json: JSON.stringify(activity) });
      if (result && typeof result === "object") {
        // stage_note only carries a reason to the database, which keeps it as review_note.
        const { stage_note: _sent, ...kept } = changes;
        setTasks((current) => current.map((item) => {
          if (item.id !== task.id) return item;
          const { stage_note: _old, ...rest } = item;
          return { ...rest, ...result, ...kept, activity_json: JSON.stringify(activity) };
        }));
      }
      if ("status" in changes) setStageSaves((count) => count + 1);
      toast({ title: "Task updated", description: message });
    } catch (error) {
      console.error("Task update failed:", error);
      setTasks((current) => current.map((item) => item.id === task.id ? previous : item));
      toast({ title: "Could not update task", description: error.message || "Please try again.", variant: "destructive" });
      return false;
    } finally {
      setSavingTaskIds((current) => current.filter((id) => id !== task.id));
    }
  };

  const handleMove = async (taskId, status) => {
    const task = tasks.find((item) => item.id === taskId);
    if (!task || (task.status || "todo") === status) return;
    const blocked = moveBlock(task, status);
    if (blocked) {
      toast({ title: "Not allowed", description: blocked, variant: "destructive" });
      return false;
    }
    // Sending a task back from Review asks why first.
    if (moveNeedsReason(task, status, user)) {
      setSendBack({ task, to: status === "review" ? "in_progress" : status });
      return false;
    }
    const message = task.status === "review" && status === "done" ? "Approved: moved to done" : `Moved to ${status.replaceAll("_", " ")}`;
    return updateTask(task, { status }, message);
  };

  const confirmSendBack = async (reason) => {
    if (!sendBack) return;
    const { task, to } = sendBack;
    const result = await updateTask(task, { status: to, stage_note: reason }, `Sent back to ${STAGE_LABELS[to] || to}: ${reason}`);
    if (result !== false) setSendBack(null);
  };

  const handleChecklistChange = async (task, changes) => {
    return updateTask(task, changes, "Checklist updated");
  };

  const handleAddComment = async (task, text) => {
    const comments = readArray(task.comments_json);
    const next = [...comments, {
      id: crypto.randomUUID(),
      text,
      author_id: user?.id,
      author_name: user?.full_name || user?.email || "Team member",
      created_at: new Date().toISOString(),
    }];
    return updateTask(task, { comments_json: JSON.stringify(next) }, "Comment added");
  };

  const handleDelete = async (task) => {
    if (!isAdmin) return;
    if (!(await confirmAction({
      title: `Delete the task “${task.title}”?`,
      description: "The task, its checklist and comments are removed. This cannot be undone.",
      confirmLabel: "Delete task",
      destructive: true,
    }))) return;
    try {
      await db.entities.Task.delete(task.id);
      setTasks((current) => current.filter((item) => item.id !== task.id));
      setSelectedTaskId("");
      setDialogOpen(false);
      toast({ title: "Task deleted", description: "The task was removed." });
    } catch (error) {
      console.error("Task deletion failed:", error);
      toast({ title: "Could not delete task", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  const changeSort = (field) => setSort((current) => ({
    field,
    direction: current.field === field && current.direction === "asc" ? "desc" : "asc",
  }));
  const sortedTasks = [...filteredTasks].sort((a, b) => {
    const field = sort.field;
    const left = field === "client" ? (lookups.clientMap[a.client_id || lookups.projectMap[a.project_id]?.client_id]?.company_name || "")
      : field === "project" ? (lookups.projectMap[a.project_id]?.name || "")
      : field === "assignee" ? (lookups.userMap[a.assigned_to]?.full_name || "")
      : a[field] ?? "";
    const right = field === "client" ? (lookups.clientMap[b.client_id || lookups.projectMap[b.project_id]?.client_id]?.company_name || "")
      : field === "project" ? (lookups.projectMap[b.project_id]?.name || "")
      : field === "assignee" ? (lookups.userMap[b.assigned_to]?.full_name || "")
      : b[field] ?? "";
    const result = String(left).localeCompare(String(right), undefined, { numeric: true });
    return sort.direction === "asc" ? result : -result;
  });

  const optionLabel = (options, value) => options.find(([key]) => key === value)?.[1] || value;
  const resetFilter = (key) => setFilter(key, DEFAULT_FILTERS[key]);
  const activeChips = [
    dashboardFilter !== "all" && { key: "summary", label: SUMMARY_LABELS[dashboardFilter] || dashboardFilter, remove: () => setDashboardFilter("all") },
    filters.search.trim() && { key: "search", label: `Search: “${filters.search.trim()}”`, remove: () => resetFilter("search") },
    filters.assignee !== ALL && { key: "assignee", label: `Assignee: ${filters.assignee === "__unassigned__" ? "Unassigned" : (lookups.userMap[filters.assignee]?.full_name || lookups.userMap[filters.assignee]?.email || (filters.assignee === user?.id ? "Me" : "Selected"))}`, remove: () => resetFilter("assignee") },
    filters.client !== ALL && { key: "client", label: `Client: ${lookups.clientMap[filters.client]?.company_name || "Selected"}`, remove: () => { resetFilter("client"); resetFilter("project"); } },
    filters.category !== ALL_CATEGORIES && { key: "category", label: `Category: ${filters.category === NO_CATEGORY ? "No category" : filters.category}`, remove: () => resetFilter("category") },
    filters.status !== "all" && { key: "status", label: `Status: ${optionLabel(STATUS_OPTIONS, filters.status)}`, remove: () => resetFilter("status") },
    filters.priority !== "all" && { key: "priority", label: `Priority: ${optionLabel(PRIORITY_OPTIONS, filters.priority)}`, remove: () => resetFilter("priority") },
    filters.project !== ALL && { key: "project", label: `Project: ${lookups.projectMap[filters.project]?.name || "Selected"}`, remove: () => resetFilter("project") },
    filters.remoteStaff !== "all" && { key: "remoteStaff", label: "Remote and hybrid assignees", remove: () => resetFilter("remoteStaff") },
    filters.due !== "all" && { key: "due", label: `Due: ${optionLabel(DUE_OPTIONS, filters.due)}`, remove: () => resetFilter("due") },
  ].filter(Boolean);

  const handleStatClick = (filter) => {
    setDashboardFilter((current) => current === filter ? "all" : filter);
    if (filter === "overdue") setFilter("due", "all");
    else setFilter("status", "all");
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Tasks"
        description={isAdmin ? "Manage delivery, ownership, and team progress" : managedMemberIds.length ? "Manage delivery and workload for your direct reports" : "Track tasks assigned to you"}
        action={(
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setPasteOpen(true)} className="gap-2"><ClipboardPaste className="h-4 w-4" aria-hidden="true" />Paste from WhatsApp</Button>
            {canManageTeamTasks && <Button onClick={openNew} className="gap-2"><Plus className="h-4 w-4" />New Task</Button>}
          </div>
        )}
      />
      {pasteOpen && <PasteFromWhatsAppDialog open onOpenChange={setPasteOpen} clients={lookups.clients} />}
      {linkMissing && (
        <p role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          You no longer have access to that task, or it was removed.
          <button type="button" className="min-h-9 text-xs font-medium hover:underline" onClick={() => setLinkMissing(false)}>Dismiss</button>
        </p>
      )}

      {!loading && !tasksUnavailable && <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={retrying} />}

      {/* No counts until tasks have loaded; if they failed, the error below explains. */}
      {loading ? (
        <div role="status" aria-label="Loading task summary" className="flex gap-2 overflow-hidden">
          {Array.from({ length: isAdmin ? 5 : 4 }, (_, index) => <Skeleton key={index} className="h-11 w-32 shrink-0 rounded-lg" />)}
        </div>
      ) : !tasksUnavailable && (
      // One compact row; on narrow screens it scrolls sideways instead of wrapping.
      <section className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" aria-label="Task summary">
        <StatPill label="Total" value={counts.total} icon={ListTodo} color="border-emerald-950/10 bg-white text-emerald-950 dark:bg-card dark:text-foreground" active={dashboardFilter === "all"} onClick={() => handleStatClick("all")} />
        <StatPill label="In Progress" value={counts.inProgress} icon={Clock3} color="border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100" active={dashboardFilter === "in_progress"} onClick={() => handleStatClick("in_progress")} />
        <StatPill label="Completed" value={counts.completed} icon={CheckCircle2} color="border-emerald-200 bg-emerald-50 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100" active={dashboardFilter === "done"} onClick={() => handleStatClick("done")} />
        <StatPill label="Overdue" value={counts.overdue} icon={AlertTriangle} color={counts.overdue ? "border-rose-200 bg-rose-50 text-rose-950 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100" : "border-emerald-950/10 bg-white text-emerald-950 dark:bg-card dark:text-foreground"} active={dashboardFilter === "overdue"} onClick={() => handleStatClick("overdue")} />
        {isAdmin && <StatPill label="Needs client" value={counts.needsClient} icon={UserRoundX} color={counts.needsClient ? "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" : "border-emerald-950/10 bg-white text-emerald-950 dark:bg-card dark:text-foreground"} active={dashboardFilter === "needs_client"} onClick={() => handleStatClick("needs_client")} />}
      </section>
      )}

      {!loading && !tasksUnavailable && (
        <CategoryBar chips={chips} total={pendingInView} value={filters.category} onChange={(value) => setFilter("category", value)} />
      )}

      <section className="space-y-3 rounded-xl border border-emerald-950/10 bg-white/85 p-3 shadow-sm dark:bg-card sm:p-4" aria-label="Task filters">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={view} onValueChange={setView}>
            <TabsList className="bg-emerald-50 dark:bg-muted">
              <TabsTrigger value="kanban" className="gap-2"><Kanban className="h-4 w-4" aria-hidden="true" />Board</TabsTrigger>
              <TabsTrigger value="list" className="gap-2"><List className="h-4 w-4" aria-hidden="true" />List</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input aria-label="Search tasks" placeholder="Search tasks, clients, projects…" value={filters.search} onChange={(event) => setFilter("search", event.target.value)} className="pl-9" />
          </div>
          <Select value={filters.assignee} onValueChange={(value) => setFilter("assignee", value)}>
            <SelectTrigger aria-label="Filter by assignee" className="w-full sm:w-44"><SelectValue placeholder="Assignee" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All assignees</SelectItem>
              <SelectItem value="__unassigned__">Unassigned</SelectItem>
              {lookups.users.map((member) => <SelectItem key={member.id} value={member.id}>{member.full_name || member.email}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filters.client} onValueChange={(value) => { setFilter("client", value); setFilter("project", ALL); }}>
            <SelectTrigger aria-label="Filter by client" className="w-full sm:w-44"><SelectValue placeholder="Client" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All clients</SelectItem>
              {lookups.clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            aria-expanded={filtersOpen}
            aria-controls="task-filter-fields"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal className="mr-2 h-4 w-4" aria-hidden="true" />Filters{moreFilterCount ? ` (${moreFilterCount})` : ""}
          </Button>
        </div>
        {filtersOpen && (
        <div id="task-filter-fields" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <Select value={filters.status} onValueChange={(value) => setFilter("status", value)}>
            <SelectTrigger aria-label="Filter by status"><SelectValue placeholder="Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {STATUS_OPTIONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filters.priority} onValueChange={(value) => setFilter("priority", value)}>
            <SelectTrigger aria-label="Filter by priority"><SelectValue placeholder="Priority" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All priorities</SelectItem>
              {PRIORITY_OPTIONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filters.project} onValueChange={(value) => setFilter("project", value)}>
            <SelectTrigger aria-label="Filter by project"><SelectValue placeholder="Project" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {availableProjects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filters.remoteStaff} onValueChange={(value) => setFilter("remoteStaff", value)}>
            <SelectTrigger aria-label="Filter by remote staff"><SelectValue placeholder="Work arrangement" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All work arrangements</SelectItem><SelectItem value="remote">Remote and hybrid assignees</SelectItem></SelectContent>
          </Select>
          <Select value={filters.due} onValueChange={(value) => setFilter("due", value)}>
            <SelectTrigger aria-label="Filter by due date"><SelectValue placeholder="Due date" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any due date</SelectItem>
              {DUE_OPTIONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        )}
        {activeChips.length > 0 && (
          <ul className="flex flex-wrap items-center gap-2" aria-label="Active filters">
            {activeChips.map((chip) => (
              <li key={chip.key}>
                <button
                  type="button"
                  onClick={chip.remove}
                  aria-label={`Remove filter ${chip.label}`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-950 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100"
                >
                  {chip.label}<X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
            <li><Button type="button" size="sm" variant="ghost" onClick={clearFilters}><FilterX className="mr-2 h-4 w-4" aria-hidden="true" />Clear all</Button></li>
          </ul>
        )}
        <p className="px-1 text-xs text-muted-foreground" aria-live="polite">{filteredTasks.length} task{filteredTasks.length === 1 ? "" : "s"} shown</p>
      </section>

      {loading ? (
        <ListSkeleton rows={6} label="Loading tasks" />
      ) : tasksUnavailable ? (
        <LoadErrorPanel what="tasks" onRetry={load} retrying={retrying} />
      ) : accessibleTasks.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed border-emerald-900/20 bg-white/60 py-16 dark:bg-card/60">
          <ListTodo className="h-10 w-10 text-emerald-800/35" />
          <div className="text-center"><p className="font-medium text-emerald-950 dark:text-foreground">{isAdmin ? "No tasks yet" : "No tasks assigned"}</p><p className="text-sm text-muted-foreground">{isAdmin ? "Create a task to start organizing delivery." : "Tasks assigned to you will appear here."}</p></div>
          {canManageTeamTasks && <Button onClick={openNew} className="gap-2"><Plus className="h-4 w-4" />New Task</Button>}
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-emerald-900/20 bg-white/60 py-14 text-center dark:bg-card/60">
          <p className="font-medium">No tasks match these filters</p><p className="mt-1 text-sm text-muted-foreground">Clear or adjust your filters to see more tasks.</p><Button variant="outline" className="mt-4" onClick={clearFilters}>Clear filters</Button>
        </div>
      ) : view === "kanban" ? (
        <TaskKanban tasks={filteredTasks} lookups={lookups} onOpen={(task) => setSelectedTaskId(task.id)} onMove={handleMove} moveBlock={moveBlock} canApprove={canApprove} />
      ) : (
        <div className="space-y-3">
        {isAdmin && bulkReport && (
          <div role="status" className="rounded-lg border border-border bg-card p-3 text-sm">
            <div className="flex items-start justify-between gap-3">
              <p><strong>{bulkReport.changed}</strong> task{bulkReport.changed === 1 ? "" : "s"} set to {bulkReport.clientName}.</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => setBulkReport(null)}>Dismiss</Button>
            </div>
            {bulkReport.failed.length > 0 && (
              <div className="mt-2 text-rose-700 dark:text-rose-300">
                <p className="font-medium">Failed ({bulkReport.failed.length}) — still selected, so you can try again:</p>
                <ul className="ml-5 list-disc">{bulkReport.failed.map(({ task, message }) => <li key={task.id}>{task.title}: {message}</li>)}</ul>
              </div>
            )}
            {bulkReport.kept.length > 0 && (
              <div className="mt-2 text-muted-foreground">
                <p className="font-medium">Kept their client ({bulkReport.kept.length}):</p>
                <ul className="ml-5 list-disc">{bulkReport.kept.map((task) => <li key={task.id}>{task.title} ({lookups.clientMap[task.client_id]?.company_name || "another client"})</li>)}</ul>
              </div>
            )}
            {bulkReport.skipped.length > 0 && (
              <div className="mt-2 text-amber-800 dark:text-amber-300">
                <p className="font-medium">Skipped ({bulkReport.skipped.length}) — their project belongs to a different client:</p>
                <ul className="ml-5 list-disc">{bulkReport.skipped.map((task) => <li key={task.id}>{task.title}</li>)}</ul>
              </div>
            )}
          </div>
        )}
        {isAdmin && selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm dark:border-emerald-900 dark:bg-emerald-950/30" aria-label="Selected tasks">
            <span className="font-medium">{selectedIds.length} selected</span>
            <Select value={bulkClient || undefined} onValueChange={setBulkClient}>
              <SelectTrigger aria-label="Client for selected tasks" className="h-8 w-52"><SelectValue placeholder="Choose client" /></SelectTrigger>
              <SelectContent>{lookups.clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name}</SelectItem>)}</SelectContent>
            </Select>
            <Button type="button" size="sm" disabled={!bulkClient} onClick={() => { setReplaceExisting(false); setBulkConfirmOpen(true); }}>Set client</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds([])}>Clear selection</Button>
          </div>
        )}
        <div className="overflow-x-auto rounded-xl border border-emerald-950/10 bg-white shadow-sm dark:bg-card">
          <table className="w-full min-w-[1080px] text-sm">
            <thead className="bg-emerald-50 text-xs uppercase tracking-wide text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100">
              <tr>
                {isAdmin && (
                  <th scope="col" className="w-10 px-3 py-3">
                    <Checkbox
                      aria-label="Select all shown tasks"
                      checked={sortedTasks.length > 0 && sortedTasks.every((task) => selectedIds.includes(task.id))}
                      onCheckedChange={(checked) => setSelectedIds(checked ? sortedTasks.map((task) => task.id) : [])}
                    />
                  </th>
                )}
                <SortableHeading label="Task" field="title" sort={sort} onSort={changeSort} />
                <SortableHeading label="Client" field="client" sort={sort} onSort={changeSort} />
                <SortableHeading label="Project" field="project" sort={sort} onSort={changeSort} />
                <SortableHeading label="Assignee" field="assignee" sort={sort} onSort={changeSort} />
                <SortableHeading label="Status" field="status" sort={sort} onSort={changeSort} />
                <SortableHeading label="Priority" field="priority" sort={sort} onSort={changeSort} />
                <SortableHeading label="Due date" field="deadline" sort={sort} onSort={changeSort} />
                <SortableHeading label="Est. hours" field="estimated_hours" sort={sort} onSort={changeSort} />
                {isAdmin && <th scope="col" className="px-3 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sortedTasks.map((task) => {
                const project = lookups.projectMap[task.project_id];
                const client = lookups.clientMap[task.client_id || project?.client_id];
                const assignee = lookups.userMap[task.assigned_to];
                const isOverdue = isBeforeToday(task.deadline, today) && task.status !== "done";
                const checklist = readArray(task.checklist_json);
                return (
                  <tr key={task.id} className="transition-colors hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20">
                    {isAdmin && (
                      <td className="px-3 py-3">
                        <Checkbox aria-label={`Select ${task.title}`} checked={selectedIds.includes(task.id)} onCheckedChange={(checked) => toggleSelected(task.id, checked === true)} />
                      </td>
                    )}
                    <td className="max-w-[280px] px-3 py-3">
                      <button type="button" onClick={() => setSelectedTaskId(task.id)} className="text-left font-medium hover:text-emerald-800 focus-visible:outline-none focus-visible:underline dark:hover:text-emerald-300">{task.title}</button>
                      {checklist.length > 0 && <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-muted-foreground">{checklist.filter((item) => item.done).length}/{checklist.length}</span>}
                      {task.description && <p className="mt-0.5 truncate text-xs text-muted-foreground">{task.description}</p>}
                    </td>
                    <td className="px-3 py-3">
                      {client ? (client.company_name || client.name) : taskNeedsClient(task, lookups.projectMap) ? (
                        <div className="flex flex-col items-start gap-1.5">
                          <NeedsClientBadge note={task.client_note} />
                          {canManageTask(task) && <TaskClientPicker task={task} clients={lookups.clients} onSetClient={setTaskClient} />}
                        </div>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-3">{project?.name || "—"}</td>
                    <td className="px-3 py-3">
                      {assignee ? <span className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-100 text-[10px] font-semibold text-emerald-950">{initials(assignee)}</span>{assignee.full_name || assignee.email}</span> : "—"}
                    </td>
                    <td className="px-3 py-3"><StatusBadge status={task.status || "todo"} /></td>
                    <td className="px-3 py-3"><PriorityBadge priority={task.priority || "medium"} /></td>
                    <td className={cn("px-3 py-3", isOverdue && "font-medium text-rose-700 dark:text-rose-300")}>{task.deadline ? <span className="inline-flex items-center gap-1.5">{isOverdue && <AlertTriangle className="h-3.5 w-3.5" />}{formatDate(task.deadline)}{isOverdue && <span className="text-xs">Overdue</span>}</span> : "—"}</td>
                    <td className="px-3 py-3">{task.estimated_hours == null ? "—" : `${task.estimated_hours}h`}</td>
                    {isAdmin && <td className="px-3 py-3"><div className="flex justify-end gap-1"><Button variant="ghost" size="icon" aria-label={`Edit ${task.title}`} onClick={() => openEdit(task)}><Pencil className="h-4 w-4" /></Button><Button variant="ghost" size="icon" aria-label={`Delete ${task.title}`} onClick={() => handleDelete(task)} className="text-rose-700 hover:bg-rose-50 hover:text-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40"><Trash2 className="h-4 w-4" aria-hidden="true" /></Button></div></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </div>
      )}

      <Dialog open={bulkConfirmOpen} onOpenChange={(open) => { if (!bulkSaving) setBulkConfirmOpen(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set client on {bulkPlan.change.length} task{bulkPlan.change.length === 1 ? "" : "s"}?</DialogTitle>
            <DialogDescription>
              {bulkPlan.change.length} task{bulkPlan.change.length === 1 ? "" : "s"} will be set to {lookups.clientMap[bulkClient]?.company_name || "this client"}. Only the client changes; any “client not listed” note is cleared.
            </DialogDescription>
          </DialogHeader>
          {bulkPlan.replacing.length > 0 && (
            <div className="space-y-2 text-sm">
              <p className="font-medium">
                {bulkPlan.replacing.length} already {bulkPlan.replacing.length === 1 ? "has" : "have"} a different client
                {replaceExisting ? " and will be changed:" : " and will be left out:"}
              </p>
              <ul className="ml-5 list-disc">
                {bulkPlan.replacing.map((task) => <li key={task.id}>{task.title}: currently {lookups.clientMap[task.client_id]?.company_name || "another client"}</li>)}
              </ul>
              <label className="flex items-center gap-2">
                <Checkbox checked={replaceExisting} onCheckedChange={(checked) => setReplaceExisting(checked === true)} disabled={bulkSaving} />
                Replace existing clients too
              </label>
            </div>
          )}
          {bulkPlan.skipped.length > 0 && (
            <div className="text-sm text-amber-800 dark:text-amber-300">
              <p className="font-medium">{bulkPlan.skipped.length} will be skipped because their project belongs to a different client:</p>
              <ul className="ml-5 list-disc">{bulkPlan.skipped.map((task) => <li key={task.id}>{task.title}</li>)}</ul>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setBulkConfirmOpen(false)} disabled={bulkSaving}>Cancel</Button>
            <Button type="button" onClick={runBulkSetClient} disabled={bulkSaving || bulkPlan.change.length === 0}>
              {bulkSaving ? "Saving…" : `Change ${bulkPlan.change.length} task${bulkPlan.change.length === 1 ? "" : "s"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TaskDialog
        open={dialogOpen}
        onOpenChange={(nextOpen) => { setDialogOpen(nextOpen); if (!nextOpen) { setEditing(null); setNewTaskDefaults(null); } }}
        task={editing || newTaskDefaults}
        users={lookups.users || []}
        clients={lookups.clients || []}
        projects={lookups.projects || []}
        workflows={workflows}
        stages={stages}
        workflowsUnavailable={workflowsUnavailable}
        canManageAssignments={canManageTeamTasks}
        categories={categoryList}
        statusBlock={dialogStatusBlock}
        onSave={handleSave}
      />
      <SendBackDialog task={sendBack?.task || null} to={sendBack?.to} onCancel={() => setSendBack(null)} onConfirm={confirmSendBack} />
      <TaskDetailsSheet
        open={Boolean(selectedTask)}
        onOpenChange={(nextOpen) => { if (!nextOpen) setSelectedTaskId(""); }}
        task={selectedTask}
        lookups={lookups}
        stages={stages}
        canEdit={Boolean(selectedTask && canManageTask(selectedTask))}
        canMove={Boolean(selectedTask && canMoveTask(selectedTask))}
        canDelete={isAdmin}
        stageSaves={stageSaves}
        saving={Boolean(selectedTask && savingTaskIds.includes(selectedTask.id))}
        onDelete={handleDelete}
        onEdit={(task) => openEdit(task)}
        onStatusChange={(task, status) => handleMove(task.id, status)}
        moveBlock={moveBlock}
        onChecklistChange={handleChecklistChange}
        onAddComment={handleAddComment}
        customerJob={selectedCustomerJob}
        requestComments={selectedCustomerJob ? requestComments.filter((comment) => comment.job_id === selectedCustomerJob.id) : []}
        clientHasNoPortal={Boolean(selectedTask && portalStatuses && portalStatuses[selectedTask.client_id || selectedCustomerJob?.client_id] !== "active")}
        isAdmin={isAdmin}
        customerJobsUnavailable={customerJobsUnavailable}
        clients={lookups.clients || []}
        onSetClient={setTaskClient}
        customerDeliveries={selectedJobDeliveries}
        onPublishCustomerDelivery={publishCustomerDelivery}
      />
    </div>
  );
}
