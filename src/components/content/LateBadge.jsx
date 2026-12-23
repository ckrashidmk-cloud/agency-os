import React from "react";

const TITLES = {
  creative: "Creative deadline has passed",
  approval: "Approval deadline has passed",
};

/** Red "Late" label. `reason` is the value from lateReason(); renders nothing when empty. */
export default function LateBadge({ reason, className = "" }) {
  if (!reason) return null;
  return (
    <span
      title={TITLES[reason] || "Late"}
      className={`inline-flex shrink-0 items-center rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white ${className}`}
    >
      Late
    </span>
  );
}
