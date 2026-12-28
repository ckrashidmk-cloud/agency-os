import React, { useCallback, useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { formatDuration } from "@/lib/format";
import StopTimerDialog from "@/components/time/StopTimerDialog";
import { TIMER_STOPPED_EVENT, isRunning, keepGoing, runningMinutes, shouldAskStillWorking } from "@/lib/forgottenTimer";

const CHECK_EVERY_MS = 60 * 1000;

/**
 * Anywhere in the app: once this person's timer has run 8 hours, asks
 * "Are you still working?". Keep going is remembered until they next open the
 * app; Stop asks for the real end time before anything is saved.
 */
export default function ForgottenTimerPrompt() {
  const { user } = useAuth();
  const [log, setLog] = useState(null);
  const [task, setTask] = useState(null);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);

  const load = useCallback(async () => {
    if (!user?.id) return;
    try {
      const { items } = await db.entities.TimeLog.filter({ user_id: user.id });
      const running = (items || []).filter(isRunning).sort((a, b) => String(b.start_time).localeCompare(String(a.start_time)))[0] || null;
      setLog(running);
      if (running?.task_id) setTask(await db.entities.Task.get(running.task_id).catch(() => null));
    } catch (error) {
      // Not being asked is better than a broken page; the timer page still warns.
      console.warn("Running timer could not be checked:", error?.message || error);
    }
  }, [user?.id]);

  // Once when the app opens (and when the person changes), then whenever a timer is stopped elsewhere.
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const reload = () => { setAsking(false); load(); };
    window.addEventListener(TIMER_STOPPED_EVENT, reload);
    return () => window.removeEventListener(TIMER_STOPPED_EVENT, reload);
  }, [load]);

  // Ask as soon as it passes 8 hours, also while the app stays open.
  useEffect(() => {
    if (!log) return undefined;
    const check = () => { if (shouldAskStillWorking(log)) setAsking(true); };
    check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [log]);

  if (!log) return null;
  const title = task?.title || "";
  return (
    <>
      <Dialog open={asking && !stopping} onOpenChange={(open) => { if (!open) { keepGoing(log.id); setAsking(false); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Are you still working?</DialogTitle>
            <DialogDescription>
              Your timer{title ? ` on “${title}”` : ""} has been running for {formatDuration(runningMinutes(log))}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => { keepGoing(log.id); setAsking(false); }}>Keep going</Button>
            <Button type="button" className="h-11 md:h-10" onClick={() => { setAsking(false); setStopping(true); }}>Stop and enter the real end time</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StopTimerDialog
        log={log}
        taskTitle={title}
        open={stopping}
        onOpenChange={(open) => {
          setStopping(open);
          // Closed without stopping: it keeps running, and is asked about again next visit.
          if (!open) keepGoing(log.id);
        }}
        onStopped={() => setLog(null)}
      />
    </>
  );
}
