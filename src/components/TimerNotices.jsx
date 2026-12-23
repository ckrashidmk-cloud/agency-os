import React from "react";
import { AlertTriangle, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/format";

/** A running timer past this many minutes asks whether the person is still working. */
export const LONG_TIMER_MINUTES = 4 * 60;

/** Shown while a timer has run for more than 4 hours. It never stops the timer by itself. */
export function LongTimerNotice({ elapsedMinutes, onStop, stopping = false }) {
  if (!(elapsedMinutes > LONG_TIMER_MINUTES)) return null;
  return (
    <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
      <p className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span><strong>Still working on this?</strong> This timer has been running for {formatDuration(elapsedMinutes)}.</span>
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onStop} disabled={stopping}>
        <Square className="mr-2 h-3.5 w-3.5" aria-hidden="true" />{stopping ? "Stopping…" : "Stop"}
      </Button>
    </div>
  );
}

/** A failed timer, time entry or status action, until dismissed or the next attempt. */
export function ActionErrorAlert({ message, onDismiss }) {
  if (!message) return null;
  return (
    <div role="alert" className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100">
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </p>
      <button type="button" onClick={onDismiss} aria-label="Dismiss error" className="rounded p-0.5 hover:bg-rose-100 dark:hover:bg-rose-900/40">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** "Could not stop the timer. It is still running, so try again. (Network down)" */
export function actionErrorMessage(what, error, extra = "") {
  const reason = error?.message ? ` (${error.message})` : "";
  return `Could not ${what}.${extra ? ` ${extra}` : ""}${reason}`;
}
