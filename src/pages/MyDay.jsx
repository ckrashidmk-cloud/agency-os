import { db } from "@/lib/dataClient";
import React, { useEffect, useState, useRef } from "react";


import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import MyLeadFollowUps from "@/components/leads/MyLeadFollowUps";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { loadSettled } from "@/lib/loadSettled";
import StatCard from "@/components/StatCard";
import SummaryRow from "@/components/SummaryRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { readLastClient, rememberLastClient } from "@/lib/taskClient";
import { ActionErrorAlert, LongTimerNotice, actionErrorMessage } from "@/components/TimerNotices";
import StopTimerDialog from "@/components/time/StopTimerDialog";
import { TIMER_STOPPED_EVENT, isForgottenTimer } from "@/lib/forgottenTimer";
import { startsBillable } from "@/lib/ownCompany";
import {
  Clock, Play, Square, CheckCircle2, AlertTriangle,
  CalendarClock, Timer, Sun, Plus,
} from "lucide-react";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { formatDuration, formatDate, todayISO, nowISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useNavigate, useSearchParams } from "react-router-dom";
import LateBadge from "@/components/content/LateBadge";
import { ClientChangesBadge } from "@/components/content/ClientDecision";
import { PLATFORM_MAP } from "@/components/content/platforms";
import { postPlatforms } from "@/lib/contentPlanning";
import { groupMyContent, lateReason, postStage, rolesOnPost, stageLabel } from "@/lib/postRules";

const ROLE_LABELS = { copywriter: "Copywriter", designer: "Designer", account_manager: "Account manager" };
const CONTENT_GROUPS = [
  { key: "late", label: "Late" },
  { key: "today", label: "Today" },
  { key: "upcoming", label: "Upcoming" },
];



const NOT_LISTED = "__not_listed__";
const NO_PROJECT = "__no_project__";

const TABS = [
  { key: "today", label: "Today" },
  { key: "overdue", label: "Overdue" },
  { key: "upcoming", label: "Upcoming" },
  { key: "completed", label: "Completed" },
];

export default function MyDay() {
  const { user } = useAuth();
  const lookups = useLookups();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState([]);
  const [posts, setPosts] = useState([]);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailures, setLoadFailures] = useState([]);
  const [activeLog, setActiveLog] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [tab, setTab] = useState("today");
  const [quickTitle, setQuickTitle] = useState("");
  // "" = not chosen yet; NOT_LISTED = "Client not listed" with a typed name.
  const [quickClient, setQuickClient] = useState("");
  const [quickProject, setQuickProject] = useState("");
  const [quickClientName, setQuickClientName] = useState("");
  const [quickError, setQuickError] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const timerRef = useRef(null);
  const [actionError, setActionError] = useState("");
  const [stopping, setStopping] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { values, failed } = await loadSettled({
        tasks: {
          label: "Tasks",
          load: () => db.entities.Task.filter({ assigned_to: user.id }, { sort: "deadline", limit: 200 }),
        },
        posts: {
          label: "Content posts",
          // Posts are read straight from the calendar; no Task records are created for them.
          load: () => db.entities.SocialPost.list(),
        },
        logs: {
          label: "Time logs",
          load: () => db.entities.TimeLog.filter({ user_id: user.id }, { sort: "-created_date", limit: 100 }),
        },
      });
      if ("tasks" in values) setTasks(values.tasks?.items || []);
      if ("posts" in values) setPosts(Array.isArray(values.posts) ? values.posts : []);
      if ("logs" in values) {
        const logItems = values.logs?.items || [];
        setLogs(logItems);
        setActiveLog(logItems.find((l) => l.start_time && !l.end_time) || null);
      }
      setLoadFailures(failed);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);
  const [stopLong, setStopLong] = useState(false);
  // Stopped from "Are you still working?" on another part of the app.
  useEffect(() => {
    const reload = () => load();
    window.addEventListener(TIMER_STOPPED_EVENT, reload);
    return () => window.removeEventListener(TIMER_STOPPED_EVENT, reload);
  }, []);

  useEffect(() => {
    if (activeLog) {
      const update = () => {
        const mins = (Date.now() - new Date(activeLog.start_time).getTime()) / 60000;
        setElapsed(Math.floor(mins));
      };
      update();
      timerRef.current = setInterval(update, 1000);
      return () => clearInterval(timerRef.current);
    } else {
      setElapsed(0);
    }
  }, [activeLog]);

  const startTimer = async (taskId) => {
    if (activeLog) return;
    setActionError("");
    try {
      const created = await db.entities.TimeLog.create({
        entry_method: "timer",
        task_id: taskId,
        user_id: user.id,
        start_time: nowISO(),
        // Time for our own company starts as non-billable.
        is_billable: startsBillable(taskId, { taskMap: Object.fromEntries(tasks.map((task) => [task.id, task])), projectMap: lookups.projectMap, clientMap: lookups.clientMap }),
        date: todayISO(),
        description: "",
      });
      setActiveLog(created);
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage("start the timer", e, "Nothing is being tracked yet; try again."));
    }
  };

  const stopTimer = async () => {
    if (!activeLog || stopping) return;
    // A timer that ran 8 hours or more asks for the real time first.
    if (isForgottenTimer(activeLog)) { setStopLong(true); return; }
    setStopping(true);
    setActionError("");
    try {
      const end = nowISO();
      const duration = Math.max(1, Math.round((new Date(end) - new Date(activeLog.start_time)) / 60000));
      await db.entities.TimeLog.update(activeLog.id, { end_time: end, duration_minutes: duration });
      setActiveLog(null);
      load();
    } catch (e) {
      console.error(e);
      // The timer stays on screen and keeps running.
      setActionError(actionErrorMessage("stop the timer", e, "It is still running, so try again."));
    } finally {
      setStopping(false);
    }
  };

  const markDone = async (taskId) => {
    setActionError("");
    try {
      await db.entities.Task.update(taskId, { status: "done" });
      load();
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage("mark the task done", e, "Its status has not changed."));
    }
  };

  const cycleStatus = async (taskId, current) => {
    const flow = { todo: "in_progress", in_progress: "review", review: "done", done: "todo" };
    setActionError("");
    try {
      await db.entities.Task.update(taskId, { status: flow[current] || "todo" });
      load();
    } catch (e) {
      console.error(e);
      setActionError(actionErrorMessage("change the task's status", e, "It has not changed."));
    }
  };

  // Staff only receive the clients and projects they can access, so these lists are already limited.
  useEffect(() => {
    if (!lookups.loaded || !user?.id) return;
    const last = readLastClient(user.id);
    if (last === NOT_LISTED || lookups.clientMap[last]) setQuickClient((current) => current || last);
  }, [lookups.loaded, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ?quickadd=1[&client=<id>] (Clients page, the phone + button) focuses quick add with that client.
  const [searchParams, setSearchParams] = useSearchParams();
  const quickTitleRef = useRef(null);
  useEffect(() => {
    if (searchParams.get("quickadd") !== "1" || !lookups.loaded) return;
    const clientId = searchParams.get("client");
    if (clientId && lookups.clientMap[clientId]) {
      setQuickClient(clientId);
      setQuickProject("");
    }
    quickTitleRef.current?.focus();
    setSearchParams({}, { replace: true });
  }, [searchParams, lookups.loaded]);

  const quickProjects = quickClient && quickClient !== NOT_LISTED
    ? lookups.projects.filter((project) => project.client_id === quickClient)
    : lookups.projects;
  const quickProjectClient = lookups.projectMap[quickProject]?.client_id || "";
  const quickClientId = quickClient === NOT_LISTED ? "" : (quickClient || quickProjectClient);

  const chooseQuickClient = (value) => {
    setQuickClient(value);
    setQuickError("");
    // Keep the project only if it belongs to the new client.
    if (value === NOT_LISTED || (quickProject && lookups.projectMap[quickProject]?.client_id !== value)) setQuickProject("");
  };

  const quickCreate = async () => {
    if (!quickTitle.trim() || quickSaving) return;
    if (quickClient === NOT_LISTED && !quickClientName.trim()) {
      setQuickError("Enter the client's name.");
      return;
    }
    if (quickClient !== NOT_LISTED && !quickClientId) {
      setQuickError("Choose a client, or choose “Client not listed”.");
      return;
    }
    setQuickSaving(true);
    setQuickError("");
    try {
      await db.entities.Task.create({
        title: quickTitle.trim(),
        assigned_to: user.id,
        status: "todo",
        priority: "medium",
        deadline: todayISO(),
        client_id: quickClientId,
        ...(quickProject ? { project_id: quickProject } : {}),
        ...(quickClient === NOT_LISTED ? { client_note: quickClientName.trim() } : {}),
      });
      rememberLastClient(user.id, quickClient === NOT_LISTED ? NOT_LISTED : quickClientId);
      if (!quickClient) setQuickClient(quickClientId);
      setQuickTitle("");
      setQuickClientName("");
      setQuickProject("");
      load();
    } catch (e) {
      console.error(e);
      // Keep everything that was typed so the user can retry.
      setQuickError(e?.message || "Could not add the task. Please try again.");
    } finally {
      setQuickSaving(false);
    }
  };

  const today = todayISO();
  const todayTasks = tasks.filter((t) => (t.deadline === today || !t.deadline) && t.status !== "done");
  const overdueTasks = tasks.filter((t) => t.deadline && t.deadline < today && t.status !== "done");
  const upcomingTasks = tasks.filter((t) => t.deadline && t.deadline > today && t.status !== "done");
  const completedTasks = tasks.filter((t) => t.status === "done");

  const myContent = groupMyContent(posts, user?.id, today);
  const myContentCount = myContent.late.length + myContent.today.length + myContent.upcoming.length;

  const todayLogs = logs.filter((l) => l.date === today);
  const todayMinutes = todayLogs.reduce((s, l) => s + (l.duration_minutes || 0), 0);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  // The workspace date, written out (noon UTC, so the day never shifts).
  const dateStr = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const firstName = (user?.full_name || "there").split(" ")[0];

  const tabCounts = {
    today: todayTasks.length,
    overdue: overdueTasks.length,
    upcoming: upcomingTasks.length,
    completed: completedTasks.length,
  };
  const tabTasks = { today: todayTasks, overdue: overdueTasks, upcoming: upcomingTasks, completed: completedTasks }[tab] || [];
  const activeTask = activeLog ? tasks.find((t) => t.id === activeLog.task_id) : null;

  return (
    <div>
      <PageHeader
        title="My Day"
        description={`${greeting}, ${firstName} · ${dateStr}`}
      />

      <LoadFailureBanner failed={loadFailures} onRetry={load} retrying={loading} />
      <ActionErrorAlert message={actionError} onDismiss={() => setActionError("")} />

      <SummaryRow label="Today summary" focusable className="mb-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Today's Time" value={formatDuration(todayMinutes)} icon={Clock} tone="primary" />
        <StatCard label="Due Today" value={todayTasks.length} icon={Sun} />
        <StatCard
          label="Overdue"
          value={overdueTasks.length}
          icon={AlertTriangle}
          tone={overdueTasks.length > 0 ? "warning" : "default"}
        />
        <StatCard label="Completed" value={completedTasks.length} icon={CheckCircle2} tone="success" />
      </SummaryRow>

      {activeLog && (
        <div className="mb-6 rounded-xl border border-primary/30 bg-primary/5 p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Timer className="h-5 w-5 text-primary" />
                <span className="text-sm font-medium text-primary">Timer Running</span>
              </div>
              <p className="mt-1 font-heading text-3xl font-bold tabular-nums">{formatDuration(elapsed)}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {lookups.projectMap[activeTask?.project_id]?.name || "No project"} · {activeTask?.title || "Task"}
              </p>
            </div>
            <Button size="lg" variant="destructive" onClick={stopTimer} disabled={stopping}>
              <Square className="mr-2 h-4 w-4" /> {stopping ? "Stopping…" : "Stop Timer"}
            </Button>
          </div>
          <LongTimerNotice elapsedMinutes={elapsed} onStop={stopTimer} stopping={stopping} />
          <StopTimerDialog log={activeLog} open={stopLong && Boolean(activeLog)} onOpenChange={setStopLong} onStopped={() => { setActiveLog(null); load(); }} />
        </div>
      )}

      <form
        className="mb-6 space-y-2"
        aria-label="Quick add a task"
        onSubmit={(e) => { e.preventDefault(); quickCreate(); }}
      >
        <div className="flex gap-2">
          <Input
            ref={quickTitleRef}
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            placeholder="Quick add a task for today…"
            aria-label="Task title"
            className="flex-1"
          />
          <Button type="submit" disabled={!quickTitle.trim() || quickSaving}>
            <Plus className="mr-2 h-4 w-4" /> {quickSaving ? "Adding…" : "Add"}
          </Button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Select value={quickClient || undefined} onValueChange={chooseQuickClient}>
            <SelectTrigger aria-label="Client"><SelectValue placeholder="Client (required)" /></SelectTrigger>
            <SelectContent>
              {lookups.clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name}</SelectItem>)}
              <SelectItem value={NOT_LISTED}>Client not listed</SelectItem>
            </SelectContent>
          </Select>
          {quickClient === NOT_LISTED ? (
            <Input
              value={quickClientName}
              onChange={(e) => { setQuickClientName(e.target.value); setQuickError(""); }}
              placeholder="Client name"
              aria-label="Client name"
              maxLength={200}
            />
          ) : (
            <Select value={quickProject || NO_PROJECT} onValueChange={(value) => { setQuickProject(value === NO_PROJECT ? "" : value); setQuickError(""); }}>
              <SelectTrigger aria-label="Project"><SelectValue placeholder="Project (optional)" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>No project</SelectItem>
                {quickProjects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
        {quickError && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{quickError}</p>}
      </form>

      {user?.id && <MyLeadFollowUps userId={user.id} services={lookups.services || []} />}

      {myContentCount > 0 && (
        <section className="mb-6 rounded-xl border p-4" aria-labelledby="my-content-heading">
          <h2 id="my-content-heading" className="mb-3 font-heading text-lg font-semibold">My content</h2>
          <div className="grid gap-4 lg:grid-cols-3">
            {CONTENT_GROUPS.map((group) => (
              <div key={group.key} className="min-w-0">
                <h3 className={cn("mb-2 text-sm font-semibold", group.key === "late" && myContent.late.length > 0 && "text-rose-600 dark:text-rose-400")}>
                  {group.label} <span className="text-muted-foreground">({myContent[group.key].length})</span>
                </h3>
                <ul className="grid gap-2">
                  {myContent[group.key].map(({ post, deadline }) => (
                    <li key={post.id}>
                      <button
                        type="button"
                        onClick={() => navigate(`/content-calendar?post=${encodeURIComponent(post.id)}`)}
                        className="w-full rounded-lg border bg-card p-3 text-left hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0 text-sm font-medium break-words">{post.title || "Untitled post"}</span>
                          <LateBadge reason={lateReason(post, today)} />
                        </span>
                        <ClientChangesBadge post={post} className="mt-1" />
                        <span className="mt-1 block text-xs text-muted-foreground break-words">
                          {[lookups.clientMap[post.client_id]?.company_name, postPlatforms(post).map((value) => PLATFORM_MAP[value]?.label || value).join(", ")].filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          <span className="rounded-full bg-muted px-1.5 py-0.5 capitalize">{stageLabel(postStage(post))}</span>
                          <span>Due {formatDate(deadline)}</span>
                          <span>{rolesOnPost(post, user?.id).map((role) => ROLE_LABELS[role]).join(", ")}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                  {myContent[group.key].length === 0 && <li className="text-xs text-muted-foreground">Nothing here.</li>}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="mb-4 flex gap-1 overflow-x-auto border-b">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors sm:px-4",
              tab === t.key
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
            <span className={cn(
              "rounded-full px-1.5 py-0.5 text-xs",
              tab === t.key ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
            )}>
              {tabCounts[t.key]}
            </span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-muted-foreground">Loading your tasks…</div>
      ) : tabTasks.length === 0 ? (
        <div className="rounded-xl border p-12 text-center text-muted-foreground">
          {tab === "today" && "No tasks due today. Enjoy the breather — or add one above."}
          {tab === "overdue" && "No overdue tasks. You're all caught up!"}
          {tab === "upcoming" && "Nothing scheduled ahead."}
          {tab === "completed" && "No completed tasks yet. Get to work!"}
        </div>
      ) : (
        <div className="space-y-2">
          {tabTasks.map((task) => {
            const isActive = activeLog?.task_id === task.id;
            const isOverdue = task.deadline && task.deadline < today && task.status !== "done";
            const project = lookups.projectMap[task.project_id];
            return (
              <div
                key={task.id}
                className={cn(
                  "flex items-center gap-3 rounded-xl border bg-card p-3 transition-colors",
                  isActive && "border-primary/40 bg-primary/5"
                )}
              >
                <button
                  onClick={() => cycleStatus(task.id, task.status)}
                  className="shrink-0"
                  title="Click to advance status"
                >
                  <PriorityBadge priority={task.priority} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className={cn("truncate text-sm font-medium", task.status === "done" && "text-muted-foreground line-through")}>
                    {task.title}
                  </p>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {project && <span className="truncate">{project.name}</span>}
                    {task.deadline && (
                      <span className={cn("inline-flex items-center gap-1", isOverdue && "font-medium text-rose-500")}>
                        <CalendarClock className="h-3 w-3" />
                        {isOverdue ? `Overdue · ${formatDate(task.deadline)}` : formatDate(task.deadline)}
                      </span>
                    )}
                  </div>
                </div>
                <StatusBadge status={task.status} />
                {task.status !== "done" && (
                  <div className="flex shrink-0 items-center gap-1">
                    {isActive ? (
                      <Button size="sm" variant="destructive" onClick={stopTimer} disabled={stopping}>
                        <Square className="mr-1 h-3 w-3" /> Stop
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => startTimer(task.id)}
                        disabled={!!activeLog}
                      >
                        <Play className="mr-1 h-3 w-3" /> Start
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => markDone(task.id)} title="Mark done">
                      <CheckCircle2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}