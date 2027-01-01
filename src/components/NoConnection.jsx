import React from "react";
import { RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The sign-in check could not reach the server. Shown at the same address, with
 * no one's data, while it tries again; a real sign-out or refusal goes to login.
 */
export default function NoConnection({ message = "No connection. Trying again…", retrying = false, onRetry }) {
  return (
    <div className="fixed inset-0 flex items-center justify-center p-6">
      <div role="alert" className="max-w-sm rounded-xl border bg-card p-6 text-center shadow-sm">
        <WifiOff className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <p className="mt-3 font-semibold">{message}</p>
        <p className="mt-1 text-sm text-muted-foreground">You stay on this page. It opens as soon as the connection is back.</p>
        <Button className="mt-4 h-11 md:h-9" onClick={onRetry} disabled={retrying}>
          <RotateCw className={`mr-2 h-4 w-4 ${retrying ? "animate-spin" : ""}`} aria-hidden="true" />
          {retrying ? "Trying…" : "Try again"}
        </Button>
      </div>
    </div>
  );
}
