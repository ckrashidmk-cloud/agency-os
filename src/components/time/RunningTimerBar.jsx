// A small line at the top of every page while your timer runs: the task, the time,
// and Stop. It sits in the page (not floating), so it never covers a button. Staff
// and admins only: customers use their own portal, which never shows it.
import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Square, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { formatDuration } from "@/lib/format";
import { TIMER_STOPPED_EVENT, runningMinutes } from "@/lib/forgottenTimer";
import { fetchRunningTimer } from "@/lib/timerService";
import { useTimerControls } from "@/components/time/useTimerControls";

const TICK_MS = 30000;

export default function RunningTimerBar({ user }) {
  const [log, setLog] = useState(null);
  const [task, setTask] = useState(null);
  const [, setTick] = useState(0);
  const staff = user && ["admin", "user"].includes(user.role);

  const load = useCallback(async () => {
    if (!staff) return;
    try { setLog(await fetchRunningTimer(user.id)); } catch { /* the last known timer stays */ }
  }, [staff, user?.id]);

  useEffect(() => { load(); }, [load]);
  // Started, stopped or switched on a page of this app.
  useEffect(() => {
    window.addEventListener(TIMER_STOPPED_EVENT, load);
    return () => window.removeEventListener(TIMER_STOPPED_EVENT, load);
  }, [load]);
  useEffect(() => {
    if (!log) return undefined;
    const timer = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [log]);
  useEffect(() => {
    let active = true;
    if (!log?.task_id) { setTask(null); return undefined; }
    Promise.resolve(db.entities.Task.get(log.task_id)).then((found) => { if (active) setTask(found || null); }, () => {});
    return () => { active = false; };
  }, [log?.task_id]);

  const controls = useTimerControls({ user, activeLog: log, setActiveLog: setLog, reload: load, taskTitle: () => task?.title || "" });

  if (!staff || (!log && !controls.notices)) return controls.dialogs;
  return (
    <>
      {log && (
        <div role="status" aria-label="Your running timer" className="mb-3 flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 py-1 pl-3 pr-1 text-sm">
          <Timer className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <Link to="/time" className="min-w-0 flex-1 truncate font-medium hover:underline" title={task?.title || ""}>{task?.title || "Timer running"}</Link>
          <span className="shrink-0 tabular-nums text-muted-foreground">{formatDuration(runningMinutes(log))}</span>
          <Button type="button" size="sm" variant="ghost" className="h-9 shrink-0 px-2 text-destructive hover:text-destructive" onClick={controls.stop} disabled={Boolean(controls.busy)} aria-label={`Stop the timer on ${task?.title || "this task"}`}>
            <Square className="mr-1 h-3.5 w-3.5" aria-hidden="true" />{controls.busy === "stop" ? "Stopping…" : "Stop"}
          </Button>
        </div>
      )}
      {controls.notices}
      {controls.dialogs}
    </>
  );
}
