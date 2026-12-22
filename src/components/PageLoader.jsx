import React from "react";

/** Fallback shown while a route's page file downloads. */
export default function PageLoader({ fullScreen = false }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center justify-center ${fullScreen ? "min-h-screen" : "py-20"}`}
    >
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden="true" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
