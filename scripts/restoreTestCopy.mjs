// Restore for the TEST copy only: turns a backup ZIP (src/lib/backup.js, format 1) into
// one SQL file that makes the test project's tables exactly what the backup holds.
//
// Refuses, before writing anything:
//   * any project ID but the test one (AGENCY OS - TEST), the live one above all;
//   * a backup made from the live project (the test copy holds sample data only);
//   * a backup that is not complete: a count that does not match its rows, a missing
//     part, an unknown format, a table a backup never holds.
// The SQL it writes refuses, before changing anything, any database without the test-copy
// marker that setup.sql leaves (the live database has none), and any database missing a
// login the records belong to (logins are never in a backup). It runs in one transaction:
// an error anywhere leaves the database as it was.
import { inflateRawSync } from "node:zlib";
import { randomBytes } from "node:crypto";

export const LIVE_REF = "kpxqjpzilsfsyeusubyb"; // AGENCY OS - LIVE: never
export const TEST_REF = "isoonryhbsllsliazpli"; // AGENCY OS - TEST: the only one allowed

// Tables a backup never holds (backup_left_out() in 20270120000000_backups.sql and
// 20270121000000_workspaces.sql).
export const NEVER_RESTORED = ["staff_invitations", "agency_customer_invitations", "client_request_links", "request_link_sessions", "backup_runs", "platform_owners", "platform_audit"];

// Columns that point at a login (auth.users). Every id in them must exist before the restore.
const LOGIN_COLUMNS = {
  agency_profiles: ["id"],
  user_account_profiles: ["user_id"],
  notification_settings: ["user_id"],
  notifications: ["recipient_id"],
  workspace_members: ["user_id"],
};

export class RestoreRefused extends Error {}

/** Refuses every project ID but the test one. */
export function checkProjectRef(ref) {
  if (!ref) throw new RestoreRefused(`STOPPED: give the test project ID: node scripts/restore-test-copy.mjs ${TEST_REF} <backup.zip>`);
  if (ref === LIVE_REF) throw new RestoreRefused(`STOPPED: ${ref} is the LIVE project. This script restores only to the test project. Nothing was written.`);
  if (ref !== TEST_REF) throw new RestoreRefused(`STOPPED: "${ref}" is not the test project (AGENCY OS - TEST, ${TEST_REF}). Nothing was written.`);
}

// --- Reading the ZIP ---------------------------------------------------------------------------

/** The files in a ZIP: Map name -> Buffer. Reads stored and deflated entries. */
export function readZip(input) {
  const bytes = Buffer.from(input);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new RestoreRefused("STOPPED: this is not a ZIP file (or it is cut short). Nothing was written.");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const files = new Map();
  for (let n = 0; n < count; n += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new RestoreRefused("STOPPED: the ZIP's file list is damaged. Nothing was written.");
    const method = bytes.readUInt16LE(at + 10);
    const compressed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const raw = bytes.subarray(dataStart, dataStart + compressed);
    if (method === 0) files.set(name, raw);
    else if (method === 8) files.set(name, inflateRawSync(raw));
    else throw new RestoreRefused(`STOPPED: ${name} is packed in a way this script cannot read (method ${method}). Nothing was written.`);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const parseJson = (files, name) => {
  const data = files.get(name);
  if (!data) throw new RestoreRefused(`STOPPED: the backup has no ${name}, so it is not complete. Nothing was written.`);
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    throw new RestoreRefused(`STOPPED: ${name} in the backup is damaged. Nothing was written.`);
  }
};

const SAFE_NAME = /^[a-z_][a-z0-9_]*$/;

/** The backup's manifest and tables, after every completeness check. */
export function readBackup(zipBytes) {
  const files = readZip(zipBytes);
  const manifest = parseJson(files, "manifest.json");
  if (manifest.format !== "agency-os-backup" || manifest.kind !== "records") throw new RestoreRefused("STOPPED: this is not an Agency OS records backup. Nothing was written.");
  if (manifest.format_version !== 1) throw new RestoreRefused(`STOPPED: backup format ${manifest.format_version} is not one this script knows (1). Nothing was written.`);
  if (manifest.complete !== true) throw new RestoreRefused("STOPPED: this backup is not marked complete. Nothing was written.");
  if (manifest.source?.project_ref === LIVE_REF) throw new RestoreRefused("STOPPED: this backup was made from the LIVE project. The test copy holds sample data only, so live data is never restored into it. Nothing was written.");
  if (!Array.isArray(manifest.tables) || !manifest.tables.length) throw new RestoreRefused("STOPPED: the backup lists no tables. Nothing was written.");
  const workspaceId = manifest.workspace?.id;
  const tables = [];
  for (const entry of manifest.tables) {
    if (!SAFE_NAME.test(entry.name || "")) throw new RestoreRefused(`STOPPED: the backup names a table "${entry.name}" that cannot be right. Nothing was written.`);
    if (NEVER_RESTORED.includes(entry.name)) throw new RestoreRefused(`STOPPED: the backup holds ${entry.name}, which a backup never holds. Nothing was written.`);
    const data = parseJson(files, entry.file);
    if (data.table !== entry.name || !Array.isArray(data.rows)) throw new RestoreRefused(`STOPPED: ${entry.file} is not the ${entry.name} table. Nothing was written.`);
    if (data.rows.length !== entry.count || data.count !== entry.count) throw new RestoreRefused(`STOPPED: ${entry.name} should have ${entry.count} rows and has ${data.rows.length}, so the backup is not complete. Nothing was written.`);
    if (data.workspace_id !== workspaceId) throw new RestoreRefused(`STOPPED: ${entry.file} is from workspace "${data.workspace_id}", not "${workspaceId}". Nothing was written.`);
    const columns = entry.columns || [];
    const keys = entry.key_columns || [];
    if (!columns.length || !keys.length || ![...columns, ...keys].every((name) => SAFE_NAME.test(name)) || !keys.every((key) => columns.includes(key))) {
      throw new RestoreRefused(`STOPPED: the columns of ${entry.name} in the backup cannot be right. Nothing was written.`);
    }
    tables.push({ name: entry.name, columns, keys, rows: data.rows });
  }
  return { manifest, tables };
}

// --- The SQL -----------------------------------------------------------------------------------

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const ident = (name) => `"${name}"`;

function dollarTag(texts) {
  for (;;) {
    const tag = `$restore_${randomBytes(6).toString("hex")}$`;
    if (!texts.some((text) => text.includes(tag))) return tag;
  }
}

// Tables other tables point at come first, in this order (and are emptied last):
// people, then workspaces, then their members. Every other table follows, A–Z.
export const RESTORE_FIRST = ["agency_profiles", "workspaces", "workspace_members"];
const rank = (name) => (RESTORE_FIRST.includes(name) ? RESTORE_FIRST.indexOf(name) : RESTORE_FIRST.length);
export const restoreOrder = (tables) => [...tables].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));

export function buildRestoreSql({ manifest, tables }) {
  const ordered = restoreOrder(tables);
  const literals = ordered.map((table) => JSON.stringify(table.rows));
  const tag = dollarTag(literals);
  const loginIds = [...new Set(ordered.flatMap((table) => (LOGIN_COLUMNS[table.name] || []).flatMap((column) => table.rows.map((row) => row[column]).filter(Boolean))))].sort();
  const total = ordered.reduce((sum, table) => sum + table.rows.length, 0);

  const parts = [`-- GENERATED by scripts/restore-test-copy.mjs. Restores an Agency OS backup into the TEST copy only.
-- Backup: workspace ${manifest.workspace?.id} (${manifest.workspace?.name}), made ${manifest.created_at} by ${manifest.created_by?.email || manifest.created_by?.id}.
-- ${ordered.length} tables, ${total} rows. Every row in these tables that is not in the backup is DELETED,
-- so each table ends up exactly as the backup holds it. Logins, invitations, request links
-- and the backup history are not touched.
--
-- Run ONLY on AGENCY OS - TEST (${TEST_REF}). It stops before changing anything when the
-- test-copy marker is missing (the live database has none), or a login the records
-- belong to is missing. Everything runs in one transaction.

begin;

do $guard$
declare
  missing text;
begin
  if to_regclass('test_copy.marker') is null then
    raise exception 'STOPPED: this is not the Agency OS test copy (the marker left by setup.sql is missing). Nothing was changed.'
      using hint = 'Run this file only on the AGENCY OS - TEST project (${TEST_REF}).';
  end if;
  if not exists (select 1 from test_copy.marker where label = 'agency-os-test') then
    raise exception 'STOPPED: this is not the Agency OS test copy (its marker is empty). Nothing was changed.';
  end if;
  select string_agg(id::text, ', ' order by id) into missing
  from unnest(${loginIds.length ? `array[${loginIds.map(quote).join(", ")}]` : "array[]::text[]"}::uuid[]) as wanted(id)
  where not exists (select 1 from auth.users u where u.id = wanted.id);
  if missing is not null then
    raise exception 'STOPPED: the backup belongs to logins this project does not have (%). Logins are never in a backup; add them first. Nothing was changed.', missing;
  end if;
end
$guard$;

-- The app's own rules (triggers) would refuse or change restored rows (locked payslips,
-- numbering, history), so they are off until the end of this transaction.
`];
  for (const table of ordered) parts.push(`alter table public.${ident(table.name)} disable trigger user;\n`);

  ordered.forEach((table, index) => {
    const temp = `restore_${index + 1}`;
    const columns = table.columns.map(ident).join(", ");
    const keys = table.keys.map(ident).join(", ");
    const others = table.columns.filter((column) => !table.keys.includes(column));
    parts.push(`
-- ${table.name}: ${table.rows.length} rows
create temp table ${temp} on commit drop as
  select * from jsonb_populate_recordset(null::public.${ident(table.name)}, ${tag}${literals[index]}${tag}::jsonb);
insert into public.${ident(table.name)} (${columns}) overriding system value
  select ${columns} from ${temp}
  on conflict (${keys}) do ${others.length ? `update set ${others.map((column) => `${ident(column)} = excluded.${ident(column)}`).join(", ")}` : "nothing"};
`);
  });
  parts.push("\n-- Rows that are not in the backup, newest tables first.\n");
  [...ordered].reverse().forEach((table) => {
    const temp = `restore_${ordered.indexOf(table) + 1}`;
    const match = table.keys.map((key) => `b.${ident(key)} = t.${ident(key)}`).join(" and ");
    parts.push(`delete from public.${ident(table.name)} t where not exists (select 1 from ${temp} b where ${match});\n`);
  });
  parts.push(`
-- Number counters that follow the restored ids.
select setval(pg_get_serial_sequence('public.task_stage_events', 'id'), greatest(coalesce((select max(id) from public.task_stage_events), 0), 1), (select count(*) > 0 from public.task_stage_events))
where to_regclass('public.task_stage_events') is not null and pg_get_serial_sequence('public.task_stage_events', 'id') is not null;

`);
  for (const table of ordered) parts.push(`alter table public.${ident(table.name)} enable trigger user;\n`);
  parts.push(`
-- Until workspaces step 6, agency_profiles decides workspace 1's membership. The trigger
-- that keeps them in step was off above, so make workspace 1's members match the
-- restored people now (this also covers a backup made before workspaces existed).
do $sync$
begin
  if to_regprocedure('public.sync_workspace_one_members()') is not null then
    perform public.sync_workspace_one_members();
  end if;
end
$sync$;

commit;

-- Compare these with summary.txt in the backup.
${ordered.map((table) => `select ${quote(table.name)} as "table", count(*) as "rows now", ${table.rows.length} as "rows in backup" from public.${ident(table.name)}`).join("\nunion all\n")}
order by 1;
`);
  return parts.join("");
}
