import React, { useEffect, useState } from "react";
import { describeStageEvent, loadStageEvents } from "@/lib/taskApproval";

/**
 * Every stage change of a task, from the permanent record the database keeps:
 * who, in what role, when, from and to, and the reason given.
 * `refreshKey` changes when the task moves, so the list reloads.
 */
export default function StageHistory({ taskId, userMap = {}, refreshKey = "" }) {
  const [state, setState] = useState({ loading: true, events: [], failed: false });

  useEffect(() => {
    let live = true;
    setState((current) => ({ ...current, loading: true }));
    loadStageEvents(taskId)
      .then((events) => { if (live) setState({ loading: false, events, failed: false }); })
      .catch(() => { if (live) setState({ loading: false, events: [], failed: true }); });
    return () => { live = false; };
  }, [taskId, refreshKey]);

  const lines = state.events.map((event) => ({ id: event.id, ...describeStageEvent(event, userMap) })).reverse();

  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">Stage history</h3>
      {state.failed ? (
        <p className="text-xs text-muted-foreground">Stage history could not be loaded. It needs the task approval database update.</p>
      ) : state.loading && !lines.length ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : !lines.length ? (
        <p className="text-xs text-muted-foreground">No stage changes recorded yet. Changes are recorded from the task approval update on.</p>
      ) : (
        <ol className="space-y-3 border-l border-border pl-4">
          {lines.map((line) => (
            <li key={line.id} className="relative">
              <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-amber-500 ring-4 ring-background" />
              <p className="text-sm font-medium">
                {line.action}
                {line.flag && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{line.flag}</span>}
              </p>
              {line.note && <p className="mt-0.5 whitespace-pre-wrap text-sm text-muted-foreground">“{line.note}”</p>}
              <p className="mt-0.5 text-xs text-muted-foreground">{line.who} ({line.role}) · {line.at ? new Date(line.at).toLocaleString() : ""}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
