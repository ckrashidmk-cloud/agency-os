import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Download, FolderDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import TechnicalDetails from "@/components/settings/TechnicalDetails";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { BACKUP_MIGRATION, BACKUP_REMIND_AFTER_DAYS, backupIsDue, daysSinceBackup } from "@/lib/backup";
import { downloadFilesBackup, downloadRecordsBackup, loadLastBackups } from "@/lib/backupService";
import { formatDate } from "@/lib/format";

const megabytes = (bytes) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;

function lastLine(run, now = new Date()) {
  if (!run) return "No backup yet.";
  const days = daysSinceBackup(run.finished_at, now);
  const when = `${formatDate(run.finished_at)}${days === 0 ? " (today)" : days === 1 ? " (yesterday)" : ` (${days} days ago)`}`;
  return `${when}${run.started_by_email ? `, by ${run.started_by_email}` : ""}`;
}

function recordsProgressText(progress) {
  if (!progress) return "";
  if (progress.step === "building") return "Building the ZIP and Excel file…";
  if (progress.step === "files") return "Reading the list of stored files…";
  return `Reading records: ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}${progress.table ? ` (${progress.table})` : ""}`;
}

/** Admins only: the reminder on the dashboard when the last backup is 7 or more days old. */
export function BackupReminder() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const migration = useMigrationReady(isAdmin ? user?.id : null, BACKUP_MIGRATION);
  const [last, setLast] = useState(undefined);
  useEffect(() => {
    if (!isAdmin || migration.state !== "ready") return undefined;
    let active = true;
    loadLastBackups().then((runs) => { if (active) setLast(runs.records); })
      .catch((error) => { console.warn("The last backup could not be checked:", error?.message || error); });
    return () => { active = false; };
  }, [isAdmin, migration.state]);
  if (!isAdmin || last === undefined || !backupIsDue(last?.finished_at)) return null;
  return (
    <div role="status" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
      <p>{last ? `The last backup was ${daysSinceBackup(last.finished_at)} days ago.` : "There is no backup of the agency's records yet."} Download one and keep it somewhere safe.</p>
      <Button asChild size="sm" variant="outline"><Link to="/settings/backup">Back up now</Link></Button>
    </div>
  );
}

/** Settings > Advanced > Backup. */
export default function BackupPanel({ downloadRecords = downloadRecordsBackup, downloadFiles = downloadFilesBackup, loadLast = loadLastBackups }) {
  const { user } = useAuth();
  const { settings } = useWorkspaceSettings();
  const migration = useMigrationReady(user?.id, BACKUP_MIGRATION);
  const [last, setLast] = useState(null);
  const [lastError, setLastError] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [done, setDone] = useState("");

  const refresh = useCallback(async () => {
    try {
      setLast(await loadLast());
      setLastError("");
    } catch (loadError) {
      setLastError(loadError?.message || "The last backup could not be checked.");
    }
  }, [loadLast]);

  useEffect(() => { if (migration.state === "ready") refresh(); }, [migration.state, refresh]);

  if (migration.state !== "ready") {
    return <NotReadyPanel state={migration.state} onRecheck={migration.recheck} migration={BACKUP_MIGRATION} what="Backups" />;
  }

  const run = async (kind) => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    setDone("");
    setProgress(null);
    try {
      if (kind === "records") {
        const built = await downloadRecords({ user, workspaceName: settings?.workspace_name || "Agency OS", onProgress: setProgress });
        setDone(`Downloaded ${built.fileName}: ${built.summary.total_rows.toLocaleString()} rows, ${built.summary.files.count.toLocaleString()} stored files listed.`);
      } else {
        const result = await downloadFiles({ user, onProgress: setProgress });
        setDone(result.files ? `Downloaded ${result.files.toLocaleString()} files (${megabytes(result.bytes)}) in ${result.parts} part${result.parts === 1 ? "" : "s"}.` : "There are no stored files to download.");
      }
      await refresh();
    } catch (runError) {
      setError({ message: runError?.message || "The backup failed.", technical: runError?.technical || "" });
      await refresh();
    } finally {
      setBusy("");
      setProgress(null);
    }
  };

  const records = last?.records;
  const due = backupIsDue(records?.finished_at);
  const filePercent = busy === "files" && progress?.totalBytes ? Math.round((progress.doneBytes / progress.totalBytes) * 100) : busy === "files" && progress?.totalFiles ? Math.round((progress.doneFiles / progress.totalFiles) * 100) : 0;
  const recordPercent = busy === "records" && progress?.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="space-y-4">
      <div role="note" className="flex gap-3 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-950 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p><span className="font-medium">A backup holds private data:</span> salaries and payslips, bank details, client contacts, invoices and money totals. Keep it where only admins can open it, and never send it by email or chat.</p>
      </div>

      <div className="rounded-lg border p-4 text-sm">
        <p><span className="font-medium">Last backup of records:</span> {lastError ? <span className="text-rose-700 dark:text-rose-300">{lastError}</span> : lastLine(records)}</p>
        {last?.files && <p className="mt-1 text-muted-foreground">Last download of stored files: {lastLine(last.files)}</p>}
        {!lastError && due && <p className="mt-2 font-medium text-amber-800 dark:text-amber-200" role="status">{records ? `It is ${daysSinceBackup(records.finished_at)} days old. Back up at least every ${BACKUP_REMIND_AFTER_DAYS} days.` : "Make the first backup now."}</p>}
      </div>

      <div className="space-y-2">
        <Button onClick={() => run("records")} disabled={Boolean(busy)} className="gap-2"><Download className="h-4 w-4" />{busy === "records" ? "Making the backup…" : "Download backup"}</Button>
        <p className="text-sm text-muted-foreground">One ZIP: every record as JSON, an Excel file to read, the list of stored files, and a summary with counts and money totals. Passwords, keys, sign-in links and request link codes are never included.</p>
        {busy === "records" && progress && (
          <div className="space-y-1" aria-live="polite">
            <Progress value={recordPercent} aria-label="Backup progress" />
            <p className="text-xs text-muted-foreground">{recordsProgressText(progress)}</p>
          </div>
        )}
      </div>

      <div className="space-y-2 border-t pt-4">
        <Button variant="outline" onClick={() => run("files")} disabled={Boolean(busy)} className="gap-2"><FolderDown className="h-4 w-4" />{busy === "files" ? "Downloading files…" : "Download stored files"}</Button>
        <p className="text-sm text-muted-foreground">The uploaded files themselves (logos, attachments, client files), as ZIP parts of about 200 MB each. Keep this page open until the last part is saved.</p>
        {busy === "files" && progress && (
          <div className="space-y-1" aria-live="polite">
            <Progress value={filePercent} aria-label="File download progress" />
            <p className="text-xs text-muted-foreground">Part {progress.part} of {progress.parts}: {progress.doneFiles.toLocaleString()} of {progress.totalFiles.toLocaleString()} files, {megabytes(progress.doneBytes)} of {megabytes(progress.totalBytes)}</p>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100">
          <p className="font-medium">The backup did not finish. Nothing incomplete was given as a backup.</p>
          <p className="mt-1">{error.message}</p>
          {error.technical && <TechnicalDetails><p>{error.technical}</p></TechnicalDetails>}
        </div>
      )}
      {done && <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">{done}</p>}

      <TechnicalDetails>
        <p>The database functions in {BACKUP_MIGRATION} check that you are an active admin, read every table page by page, and record each backup in backup_runs. The page compares the row counts at the start and the end with what it read, and gives no file when they differ. Left out: auth (logins, passwords, sessions), staff and customer invitations, request link codes and their sessions. Restore is for the test copy only: scripts/restore-test-copy.mjs.</p>
      </TechnicalDetails>
    </div>
  );
}
