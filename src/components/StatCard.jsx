import React from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * A labelled number. While `loading` it shows a placeholder instead of the value;
 * when `unavailable` (its data failed to load) it shows "—" and says so, never 0.
 */
export default function StatCard({ label, value, icon: Icon, hint, tone = "default", loading = false, unavailable = false }) {
  const toneClasses = {
    default: "bg-card text-card-foreground",
    primary: "bg-primary text-primary-foreground",
    success: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
    warning: "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
    danger: "bg-rose-50 text-rose-900 dark:bg-rose-950 dark:text-rose-100",
  };
  const waiting = loading || unavailable;
  return (
    <div className={cn("min-w-0 rounded-xl border p-4 shadow-sm sm:p-5", toneClasses[waiting ? "default" : tone])} aria-busy={loading || undefined}>
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-sm font-medium opacity-80">{label}</p>
        {Icon && <Icon className="h-5 w-5 shrink-0 opacity-80" aria-hidden="true" />}
      </div>
      {loading ? (
        <>
          <Skeleton className="mt-3 h-7 w-20" />
          <span className="sr-only">Loading</span>
        </>
      ) : unavailable ? (
        <>
          <p className="mt-2 font-heading text-2xl font-bold" aria-hidden="true">—</p>
          <p className="mt-1 text-xs text-muted-foreground">Couldn’t load</p>
        </>
      ) : (
        <>
          <p className="mt-2 font-heading text-2xl font-bold">{value}</p>
          {hint && <p className="mt-1 text-xs opacity-70">{hint}</p>}
        </>
      )}
    </div>
  );
}
