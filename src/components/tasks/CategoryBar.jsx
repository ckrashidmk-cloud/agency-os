import React from "react";
import { cn } from "@/lib/utils";
import { ALL_CATEGORIES } from "@/lib/taskApproval";

/**
 * One row of category chips under the task summary. Each shows its pending tasks
 * (not Done) and a red dot when any of them is overdue. On narrow screens the row
 * scrolls sideways, like the summary above it.
 */
export default function CategoryBar({ chips, total, value, onChange }) {
  const chip = (key, label, count, overdue, active) => (
    <button
      key={key}
      type="button"
      aria-pressed={active}
      aria-label={`${label}, ${count} pending${overdue ? `, ${overdue} overdue` : ""}`}
      onClick={() => onChange(active && key !== ALL_CATEGORIES ? ALL_CATEGORIES : key)}
      title={overdue ? `${overdue} overdue` : undefined}
      className={cn(
        "relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600",
        active
          ? "border-emerald-700 bg-emerald-700 font-semibold text-white dark:border-emerald-500 dark:bg-emerald-600"
          : "border-emerald-950/10 bg-white text-emerald-950 hover:bg-emerald-50 dark:border-border dark:bg-card dark:text-foreground dark:hover:bg-muted",
      )}
    >
      {label}
      <span className={cn("text-xs tabular-nums", active ? "text-white/85" : "text-muted-foreground")}>({count})</span>
      {overdue > 0 && (
        <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />
      )}
    </button>
  );

  const shown = value && value !== ALL_CATEGORIES && !chips.some((item) => item.value === value)
    ? [...chips, { value, label: value, pending: 0, overdue: 0 }]
    : chips;

  return (
    <nav className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" aria-label="Task categories">
      {chip(ALL_CATEGORIES, "All Categories", total, 0, !value || value === ALL_CATEGORIES)}
      {shown.map((item) => chip(item.value, item.label, item.pending, item.overdue, value === item.value))}
    </nav>
  );
}
