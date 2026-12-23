import React, { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** Amber label for a task with no client (on the task or its project), with the name typed at quick add. */
export function NeedsClientBadge({ note, className = "" }) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200", className)}>
      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate">Needs client{note ? `: ${note}` : ""}</span>
    </span>
  );
}

/**
 * Picks a client for one task without opening the full form.
 * `clients` must already be limited to those the user can access.
 * `onSetClient(task, clientId)` resolves true when saved.
 */
export function TaskClientPicker({ task, clients = [], onSetClient, className = "" }) {
  const [saving, setSaving] = useState(false);
  const choose = async (clientId) => {
    setSaving(true);
    try {
      await onSetClient(task, clientId);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Select value="" onValueChange={choose} disabled={saving || !clients.length}>
      <SelectTrigger aria-label={`Set client for ${task.title}`} className={cn("h-8 w-44 text-xs", className)}>
        <SelectValue placeholder={saving ? "Saving…" : clients.length ? "Set client…" : "No clients available"} />
      </SelectTrigger>
      <SelectContent>
        {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || client.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
