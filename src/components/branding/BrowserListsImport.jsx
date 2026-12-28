import React, { useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { SHARED_LISTS, browserOnlyItems, importBrowserLists } from "@/lib/sharedLists";

/**
 * Theme presets, industries, budget types and expense categories used to be saved
 * in one browser. If this browser has some the workspace does not, an admin can
 * add them to the shared lists, once.
 */
export default function BrowserListsImport() {
  const { user } = useAuth();
  const { settings, saveSettings } = useWorkspaceSettings();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  if (user?.role !== "admin" || done) return null;
  const extra = browserOnlyItems(settings);
  const names = Object.keys(extra);
  if (!names.length) return null;
  const count = names.reduce((sum, name) => sum + extra[name].length, 0);
  const what = names.map((name) => `${extra[name].length} ${SHARED_LISTS[name].label}`).join(", ");

  const run = async () => {
    setBusy(true);
    try {
      const imported = await importBrowserLists(saveSettings, settings);
      setDone(true);
      toast({ title: "Imported", description: `${imported} ${imported === 1 ? "item is" : "items are"} now shared with the whole workspace.` });
    } catch (error) {
      toast({ title: "Not imported", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Lists saved in this browser" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3 text-sm">
      <p className="min-w-0 flex-1">
        This browser has {count === 1 ? "an item" : `${count} items`} saved only here ({what}). Import them so every admin and staff member can use them.
      </p>
      <Button type="button" size="sm" onClick={run} disabled={busy}>
        <Upload className="mr-2 h-4 w-4" aria-hidden="true" />{busy ? "Importing…" : `Import ${count} ${count === 1 ? "item" : "items"} saved in this browser`}
      </Button>
    </section>
  );
}
