// Restore a backup into the TEST copy only:
//   node scripts/restore-test-copy.mjs isoonryhbsllsliazpli <backup.zip> [restore.sql]
// Writes one SQL file (it connects to nothing and needs no key). Run that file in the
// TEST project's SQL Editor, or with psql in your own Terminal. Refuses the live project,
// a backup from the live project, an incomplete backup; the SQL refuses any database
// without the test-copy marker. See supabase/test-copy/README.md, "Restore a backup".
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { RestoreRefused, buildRestoreSql, checkProjectRef, readBackup } from "./restoreTestCopy.mjs";

const [ref, zipPath, outPath] = process.argv.slice(2);
try {
  checkProjectRef(ref);
  if (!zipPath) throw new RestoreRefused("STOPPED: give the backup ZIP: node scripts/restore-test-copy.mjs <test project ID> <backup.zip>");
  const backup = readBackup(readFileSync(zipPath));
  const out = resolve(outPath || resolve(dirname(zipPath), `restore-${basename(zipPath, ".zip")}.sql`));
  writeFileSync(out, buildRestoreSql(backup));
  const rows = backup.tables.reduce((sum, table) => sum + table.rows.length, 0);
  console.log(`Wrote ${out}\n${backup.tables.length} tables, ${rows} rows, workspace ${backup.manifest.workspace?.id}, made ${backup.manifest.created_at}.`);
  console.log("Run it only in the AGENCY OS - TEST project (SQL Editor, or psql in your own Terminal). It refuses any database without the test-copy marker.");
} catch (error) {
  console.error(error instanceof RestoreRefused ? error.message : `STOPPED: ${error.message}`);
  process.exit(1);
}
