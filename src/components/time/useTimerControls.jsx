// Start, stop and switch, the same on My Day, Time Tracking and the timer bar.
// One running timer per person: pressing Start while one runs asks to switch.
// A finished (Done) task is reopened first, by someone the approval rules allow.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import StopTimerDialog from "@/components/time/StopTimerDialog";
import { formatDuration } from "@/lib/format";
import { isForgottenTimer, runningMinutes } from "@/lib/forgottenTimer";
import { db } from "@/lib/dataClient";
import { stageMoveBlock } from "@/lib/taskApproval";
import { announceTimerChanged, fetchRunningTimer, startTimer, stopTimer, switchTimer, timerError } from "@/lib/timerService";

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * activeLog / setActiveLog: the page's running timer. reload(): the page reads its
 * entries again. taskTitle(id): a task's name. taskFor(id): the task itself, to see
 * whether it is Done. userMap: people by id, for the reopening rules.
 */
export function useTimerControls({ user, activeLog, setActiveLog, reload, taskTitle, taskFor, userMap = {} }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [overlaps, setOverlaps] = useState([]);
  const [ask, setAsk] = useState(null); // { from, entry }: the Switch question
  const [longStop, setLongStop] = useState(null); // { log, then: "stop" | "switch", entry }
  const [reopen, setReopen] = useState(null); // { entry, block }: a Done task, reopen it first?
  const busyRef = useRef(false);
  const title = useCallback((id) => taskTitle?.(id) || "a task", [taskTitle]);

  // Another device may have started or stopped a timer: read the running timer again on
  // coming back. Only that one small read, so nothing else on the page resets.
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return undefined;
    const back = () => {
      if (document.visibilityState === "hidden" || busyRef.current) return;
      fetchRunningTimer(userId).then((log) => setActiveLog((current) => (current?.id === log?.id && current?.end_time === log?.end_time ? current : log)), () => {});
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => { document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, [userId, setActiveLog]);

  const run = async (key, action) => {
    if (busyRef.current) return; // a double click does nothing
    busyRef.current = true;
    setBusy(key);
    setError("");
    try { await action(); } finally { busyRef.current = false; setBusy(""); }
  };

  const done = (result, started = null) => {
    setActiveLog(started);
    setOverlaps(result?.overlaps || []);
    announceTimerChanged(started?.id || result?.stopped?.id || "");
    reload?.();
  };

  /** What really runs now, read from the database. undefined when it cannot be read. */
  const runningNow = async () => {
    try { const log = await fetchRunningTimer(user?.id); setActiveLog(log); return log; } catch { return undefined; }
  };

  const start = (entry) => {
    if (busyRef.current) return;
    const task = taskFor?.(entry.task_id);
    if (task?.status === "done") {
      setReopen({ entry, block: stageMoveBlock(task, "in_progress", user, userMap) });
      return;
    }
    begin(entry);
  };

  // Reopen (Done → In Progress), then start. The database checks who may reopen.
  const confirmReopen = async () => {
    if (!reopen || reopen.block) return;
    const { entry } = reopen;
    let reopened = false;
    await run("reopen", async () => {
      try {
        await db.entities.Task.update(entry.task_id, { status: "in_progress" });
        reopened = true;
      } catch (reopenError) {
        setError(`Could not reopen ${title(entry.task_id)}, so no timer was started. (${reopenError?.message || "Unknown error"})`);
      }
    });
    setReopen(null);
    if (!reopened) return;
    reload?.();
    begin(entry);
  };

  const begin = (entry) => {
    if (busyRef.current) return;
    if (activeLog) { if (activeLog.task_id !== entry.task_id) setAsk({ from: activeLog, entry }); return; }
    run("start", async () => {
      try {
        const started = await startTimer(user.id, entry);
        done(null, started);
      } catch (startError) {
        // A timer already runs (another device): show it with the Switch question.
        if (timerError(startError)?.kind === "running") {
          const log = await runningNow();
          if (log && log.task_id !== entry.task_id) { setAsk({ from: log, entry }); return; }
          if (log) return;
        }
        setError(`Could not start the timer. Nothing is being tracked yet; try again. (${startError?.message || "Unknown error"})`);
      }
    });
  };

  const doSwitch = (from, entry, real = {}) => run("switch", async () => {
    setAsk(null);
    try {
      const result = await switchTimer(from, entry, real);
      done(result, result.started);
    } catch (switchError) {
      // Never guessed: read what really runs, and say so.
      const log = await runningNow();
      if (log === undefined || offline()) {
        setError(`Could not switch: the connection seems to be lost. Your timer on ${title(from.task_id)} was not changed by this page; check again when you are back online.`);
      } else if (log && log.task_id === entry.task_id && log.id !== from.id) {
        done(null, log); // It went through; only the answer was lost.
      } else if (log && log.id === from.id) {
        setError(`Could not switch. Your timer on ${title(from.task_id)} is still running. (${switchError?.message || "Unknown error"})`);
      } else {
        setError(`Could not switch. ${log ? `Your timer on ${title(log.task_id)} is running.` : "No timer is running now."} (${switchError?.message || "Unknown error"})`);
      }
    }
  });

  const confirmSwitch = () => {
    if (!ask) return;
    const { from, entry } = ask;
    // A timer left running 8 hours or more: the real stop time first, as when stopping.
    if (isForgottenTimer(from)) { setAsk(null); setLongStop({ log: from, then: "switch", entry }); return; }
    doSwitch(from, entry);
  };

  const stop = () => {
    if (!activeLog || busyRef.current) return;
    if (isForgottenTimer(activeLog)) { setLongStop({ log: activeLog, then: "stop" }); return; }
    const log = activeLog;
    run("stop", async () => {
      try {
        done(await stopTimer(log), null);
      } catch (stopError) {
        if (timerError(stopError)?.kind === "stopped") { await runningNow(); reload?.(); return; } // stopped on another device
        setError(`Could not stop the timer. It is still running, so try again. (${stopError?.message || "Unknown error"})`);
      }
    });
  };

  const dialogs = (
    <>
      <Dialog open={Boolean(ask)} onOpenChange={(open) => { if (!open && !busy) setAsk(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Switch task?</DialogTitle>
            <DialogDescription>
              {ask && `You are working on ${title(ask.from.task_id)} (${formatDuration(runningMinutes(ask.from))}). Stop it and start ${title(ask.entry.task_id)}?`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => setAsk(null)} disabled={Boolean(busy)}>Cancel</Button>
            <Button type="button" className="h-11 md:h-10" onClick={confirmSwitch} disabled={Boolean(busy)}>{busy === "switch" ? "Switching…" : "Switch"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(reopen)} onOpenChange={(open) => { if (!open && !busy) setReopen(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>This task is finished. Reopen it first?</DialogTitle>
            <DialogDescription>
              {reopen && (reopen.block
                ? `${title(reopen.entry.task_id)} is Done. ${reopen.block} No timer was started.`
                : `Reopening moves ${title(reopen.entry.task_id)} back to In Progress, then the timer starts.`)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => setReopen(null)} disabled={Boolean(busy)}>{reopen?.block ? "OK" : "Cancel"}</Button>
            {reopen && !reopen.block && (
              <Button type="button" className="h-11 md:h-10" onClick={confirmReopen} disabled={Boolean(busy)}>{busy === "reopen" ? "Reopening…" : "Reopen and start"}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StopTimerDialog
        log={longStop?.log || null}
        taskTitle={longStop ? title(longStop.log.task_id) : ""}
        open={Boolean(longStop)}
        onOpenChange={(open) => { if (!open) setLongStop(null); }}
        // For a switch, the real time is used by the switch itself: one step.
        onRealTime={longStop?.then === "switch" ? (patch) => { const { log, entry } = longStop; setLongStop(null); doSwitch(log, entry, { realEnd: patch.end_time, note: patch.timer_note }); } : undefined}
        onStopped={(result) => { setLongStop(null); done(result, null); }}
      />
    </>
  );

  const notices = (error || overlaps.length > 0) ? (
    <div className="mb-4 space-y-2">
      {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {overlaps.map((overlap) => (
        <p key={overlap.id} role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{overlap.text}</span>
          <Link to={`/time?edit=${overlap.id}`} className="font-medium underline">Edit</Link>
        </p>
      ))}
    </div>
  ) : null;

  return { start, stop, busy, error, overlaps, dialogs, notices };
}
