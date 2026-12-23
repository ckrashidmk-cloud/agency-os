import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { canDeleteClient, countClientLinks } from "@/lib/clientLinks";

/**
 * Confirms a client delete. Linked records are counted first; if any exist (or
 * cannot be checked) the client can only be marked inactive. Linked records are
 * never deleted from here.
 */
export default function DeleteClientDialog({ client, onOpenChange, onDelete, onMarkInactive }) {
  const [state, setState] = useState({ loading: true, links: [], failed: [], error: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!client) return undefined;
    let active = true;
    setState({ loading: true, links: [], failed: [], error: "" });
    countClientLinks(db, client.id)
      .then((result) => { if (active) setState({ loading: false, ...result, error: "" }); })
      .catch((error) => { if (active) setState({ loading: false, links: [], failed: [], error: error.message || "Could not check linked records." }); });
    return () => { active = false; };
  }, [client]);

  const name = client?.company_name || client?.name || "this client";
  const deletable = !state.loading && !state.error && canDeleteClient(state);
  const alreadyInactive = client?.status === "inactive";

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
      onOpenChange(false);
    } catch {
      // The page shows the error; keep this dialog open so the user can retry.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(client)} onOpenChange={(open) => !busy && onOpenChange(open)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>
            {state.loading
              ? "Checking for linked records…"
              : deletable
                ? "No linked records were found. Deleting cannot be undone."
                : "This client still has linked records, so it cannot be deleted. Mark it inactive instead to hide it from active lists and keep its history."}
          </DialogDescription>
        </DialogHeader>

        {!state.loading && state.links.length > 0 && (
          <ul className="grid gap-1 rounded-lg border border-border p-3 text-sm" aria-label="Linked records">
            {state.links.map((link) => (
              <li key={link.entity} className="flex justify-between gap-3">
                <span>{link.label}</span>
                <span className="font-semibold">{link.count}</span>
              </li>
            ))}
          </ul>
        )}
        {!state.loading && (state.failed.length > 0 || state.error) && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            {state.error || `Could not check: ${state.failed.join(", ")}. To be safe, deleting is turned off.`}
          </p>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          {!state.loading && !alreadyInactive && (
            <Button type="button" variant={deletable ? "outline" : "default"} onClick={() => run(() => onMarkInactive(client))} disabled={busy}>Mark inactive</Button>
          )}
          {deletable && (
            <Button type="button" variant="destructive" onClick={() => run(() => onDelete(client))} disabled={busy}>Delete permanently</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
