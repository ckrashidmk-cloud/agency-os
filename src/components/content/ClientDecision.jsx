import React from "react";
import { formatDate } from "@/lib/format";
import { approvedBy, clientDecision, clientRequestedChanges } from "@/lib/postRules";

/** Amber label for posts the client sent back from the portal. */
export function ClientChangesBadge({ post, className = "" }) {
  if (!clientRequestedChanges(post)) return null;
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white ${className}`}>
      Changes requested by client
    </span>
  );
}

const neutral = "border-border bg-muted text-foreground";

/** Who approved the post, the client's latest decision and comment, and any earlier comment. */
export function ClientDecisionNote({ post }) {
  const decision = clientDecision(post);
  const previous = post?.client_previous_comment || "";
  const byAgency = approvedBy(post) === "agency";
  if (!decision || byAgency) {
    if (!byAgency && !previous) return null;
    return (
      <div role="note" aria-label="Client decision" className={`rounded-lg border p-2 text-sm ${neutral}`}>
        {byAgency && <p className="font-medium">Approved by the agency</p>}
        {previous && <p className={byAgency ? "mt-1" : ""}><span className="font-medium">Earlier client comment:</span> “{previous}”</p>}
      </div>
    );
  }
  const approved = decision.decision === "approved";
  const who = decision.by ? ` by ${decision.by}` : "";
  const when = decision.at ? ` on ${formatDate(String(decision.at).slice(0, 10))}` : "";
  return (
    <div
      role="note"
      aria-label="Client decision"
      className={`rounded-lg border p-2 text-sm ${approved
        ? "border-emerald-200 bg-emerald-50 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100"
        : "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100"}`}
    >
      <p className="font-medium">{approved ? "Approved by the client" : "Changes requested by the client"}{who}{when}</p>
      {decision.comment && <p className="mt-1 whitespace-pre-wrap break-words">“{decision.comment}”</p>}
    </div>
  );
}
