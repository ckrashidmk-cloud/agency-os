import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, FolderLock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { requireSupabase } from "@/lib/supabaseClient";
import { loadWorkspaceSettings } from "@/lib/workspaceSettingsService";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { confirmAction } from "@/components/ConfirmDialog";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import { PRIVATE_FILES_MIGRATION } from "@/lib/fileStorage";
import { KIND_LABELS, checkFiles, countByKind, findOldFiles, moveOldFiles } from "@/lib/fileMigration";

/** Everything that can hold a file, as the admin sees it. */
export async function loadFileLists() {
  const [tasks, mediaAssets, clients, users, expenses, posts, settings, accounts] = await Promise.all([
    db.entities.Task.list("-created_date", 5000),
    db.entities.MediaAsset.list("-created_date", 5000),
    db.entities.Client.list("-created_date", 5000),
    db.entities.User.list("-created_date", 5000),
    db.entities.Expense.list("-created_date", 5000),
    db.entities.SocialPost.list("-created_date", 5000),
    loadWorkspaceSettings(),
    requireSupabase().from("user_account_profiles").select("user_id,display_name,avatar_url").then(({ data, error }) => {
      if (error) throw error;
      return data || [];
    }),
  ]);
  return { tasks, mediaAssets, clients, users, expenses, posts, settings, accounts };
}

/**
 * Settings > Advanced > Files: copy files out of the old public bucket, then check.
 * Closing public access is a separate migration, written once the check passes.
 */
export default function FileMigrationPanel({ loadLists = loadFileLists }) {
  const { user } = useAuth();
  const { reloadSettings } = useWorkspaceSettings();
  const migration = useMigrationReady(user?.id, PRIVATE_FILES_MIGRATION);
  const [lists, setLists] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [check, setCheck] = useState(null);

  const scan = useCallback(async () => {
    setError("");
    try {
      setLists(await loadLists());
    } catch (loadError) {
      setError(loadError?.message || "The records could not be loaded.");
    }
  }, [loadLists]);

  useEffect(() => { if (migration.state === "ready") scan(); }, [migration.state, scan]);

  if (migration.state !== "ready") {
    return <NotReadyPanel state={migration.state} onRecheck={migration.recheck} migration={PRIVATE_FILES_MIGRATION} what="Moving files to private storage" />;
  }

  const items = lists ? findOldFiles(lists) : [];
  const movable = items.filter((item) => item.movable);
  const typed = items.filter((item) => !item.movable);

  const move = async () => {
    if (busy || !movable.length) return;
    const ok = await confirmAction({
      title: `Move ${movable.length} file${movable.length === 1 ? "" : "s"} to private storage?`,
      description: "Each file is copied, and its record then points at the copy. The originals are kept, and each record keeps its old link, so this can be undone. Links shared earlier keep working until public access is closed.",
      confirmLabel: "Move files",
    });
    if (!ok) return;
    setBusy("move");
    setResult(null);
    setCheck(null);
    setProgress({ done: 0, total: movable.length });
    try {
      const outcome = await moveOldFiles(movable, { adminId: user.id, onProgress: (done, total) => setProgress({ done, total }) });
      setResult(outcome);
      await scan();
      reloadSettings?.();
    } finally {
      setBusy("");
      setProgress(null);
    }
  };

  const runCheck = async () => {
    if (busy || !lists) return;
    setBusy("check");
    setError("");
    try {
      const fresh = await loadLists();
      setLists(fresh);
      setCheck(await checkFiles(fresh));
    } catch (checkError) {
      setError(checkError?.message || "The check could not run.");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border p-4">
        <h3 className="flex items-center gap-2 font-heading font-semibold"><FolderLock className="h-4 w-4" aria-hidden="true" />Move files to private storage</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          New files are already private. Files uploaded before can still be opened by anyone with their link. Move them here, then check. Branding images (logo, favicon, login background) stay public, because they show before sign-in.
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error} <Button variant="link" className="h-auto p-0" onClick={scan}>Try again</Button></p>}
        {!lists && !error && <p className="mt-3 text-sm text-muted-foreground" role="status">Checking…</p>}
        {lists && (
          <>
            <h4 className="mt-4 text-sm font-medium">1. Move</h4>
            {movable.length === 0
              ? <p className="mt-1 flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />No files left to move.</p>
              : (
                <ul className="mt-1 space-y-1 text-sm" aria-label="Files to move">
                  {countByKind(movable).map((row) => <li key={row.kind}>{row.label}: <strong>{row.count}</strong></li>)}
                </ul>
              )}
            {typed.length > 0 && (
              <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
                {typed.length} link{typed.length === 1 ? " was" : "s were"} typed by hand into posts as a cover image and point at old files: {typed.map((item) => item.name || "Untitled post").join(", ")}. Upload those images to the post instead; they stop working when public access is closed.
              </p>
            )}
            {progress && <p className="mt-2 text-sm" role="status">Moving {progress.done} of {progress.total}…</p>}
            {result && (
              <div className="mt-2 text-sm" role="status">
                <p>{result.moved} moved{result.failed.length ? `, ${result.failed.length} not moved` : ""}.</p>
                {result.failed.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-destructive" aria-label="Files not moved">
                    {result.failed.map(({ item, message }) => <li key={item.key}>{KIND_LABELS[item.kind]}: {item.name || item.path}: {message}</li>)}
                  </ul>
                )}
              </div>
            )}
            <Button className="mt-3 h-11 md:h-10" onClick={move} disabled={Boolean(busy) || movable.length === 0}>
              {busy === "move" ? "Moving…" : movable.length ? `Move ${movable.length} file${movable.length === 1 ? "" : "s"}` : "Nothing to move"}
            </Button>

            <h4 className="mt-5 text-sm font-medium">2. Check</h4>
            <p className="text-sm text-muted-foreground">Counts the records still using old links, and opens every new file.</p>
            {check && (
              <div className="mt-2 text-sm" role="status">
                <p>Old links left: <strong>{check.oldLeft}</strong>. New files checked: <strong>{check.checked}</strong>. Missing: <strong>{check.missing.length}</strong>.</p>
                {check.missing.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-destructive" aria-label="Missing files">
                    {check.missing.map((file) => <li key={`${file.bucket}/${file.path}`}>{KIND_LABELS[file.kind]}: {file.name || file.path}</li>)}
                  </ul>
                )}
                {check.ready
                  ? <p className="mt-2 flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />Ready to close public access. The last step is a database update that makes the old bucket private; originals are still kept.</p>
                  : <p className="mt-2 text-amber-800 dark:text-amber-300">Not ready to close public access yet.</p>}
              </div>
            )}
            <Button variant="outline" className="mt-3 h-11 md:h-10" onClick={runCheck} disabled={Boolean(busy)}>{busy === "check" ? "Checking…" : "Check files"}</Button>
          </>
        )}
      </div>
    </div>
  );
}
