import React from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Names the lists that failed to load and offers a retry; renders nothing when all loaded. */
export default function LoadFailureBanner({ failed = [], onRetry, retrying = false }) {
  if (!failed.length) return null;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          Couldn’t load: <strong>{failed.join(", ")}</strong>. Everything else on this page is up to date.
        </span>
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
        <RotateCw className={`mr-2 h-4 w-4 ${retrying ? "animate-spin" : ""}`} aria-hidden="true" />
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}
