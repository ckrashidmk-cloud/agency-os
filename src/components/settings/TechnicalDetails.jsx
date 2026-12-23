import React from "react";
import { ChevronRight } from "lucide-react";

/**
 * Names of services, database rules, secrets and addresses, kept out of the normal
 * view: a closed panel, shown to admins only.
 */
export default function TechnicalDetails({ isAdmin = true, children }) {
  if (!isAdmin) return null;
  return (
    <details className="group mt-4 rounded-lg border bg-muted/30 text-sm">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
        Technical details
      </summary>
      <div className="space-y-2 break-words border-t px-4 py-3 text-xs text-muted-foreground">{children}</div>
    </details>
  );
}
