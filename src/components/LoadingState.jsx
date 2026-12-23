import React from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Grey placeholder boxes in the shape of a row of summary cards.
 * Shown until the numbers have loaded, so nobody sees a 0 that is not real.
 */
export function SummarySkeleton({ count = 4, className, label = "Loading summary" }) {
  return (
    <div role="status" aria-label={label} className={cn("flex gap-3 overflow-hidden sm:grid sm:grid-cols-2 lg:grid-cols-4", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="w-36 shrink-0 rounded-xl border bg-card p-4 shadow-sm sm:w-auto">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-3 h-7 w-16" />
        </div>
      ))}
    </div>
  );
}

/** Placeholder rows in the shape of a list or table. */
export function ListSkeleton({ rows = 5, className, label = "Loading" }) {
  return (
    <div role="status" aria-label={label} className={cn("space-y-2 rounded-xl border bg-card p-4", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Placeholder cards in the shape of a card grid. */
export function CardGridSkeleton({ count = 6, className, label = "Loading" }) {
  return (
    <div role="status" aria-label={label} className={cn("grid gap-4 sm:grid-cols-2 lg:grid-cols-3", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="space-y-3 rounded-xl border bg-card p-5">
          <Skeleton className="h-10 w-10 rounded-lg" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </div>
  );
}

/**
 * Shown instead of numbers or a list when they could not be loaded at all.
 * `what` names the data, for example "staff records".
 */
export function LoadErrorPanel({ what = "this page", onRetry, retrying = false, className }) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100",
        className,
      )}
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Couldn’t load {what}. Check your connection and retry.</span>
      </p>
      {onRetry && (
        <Button type="button" size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
          <RotateCw className={cn("mr-2 h-4 w-4", retrying && "animate-spin")} aria-hidden="true" />
          {retrying ? "Retrying…" : "Retry"}
        </Button>
      )}
    </div>
  );
}
