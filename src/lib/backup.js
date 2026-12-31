// Backups: every business record as JSON, a readable Excel file, the list of stored
// files and a summary, in one ZIP; and the stored files themselves, in parts.
//
// The database decides what a backup reads and checks that the caller is an admin
// (supabase/migrations/20270120000000_backups.sql). This file reads it all, page by
// page, checks that nothing is missing, and builds the files. A backup with anything
// missing is never built: it fails with an error that says what went wrong.
//
// The format (format_version 1), so a backup can be read without this app:
//   README.txt            what the file is, and to keep it safe
//   manifest.json         format, workspace, who and when, every table with its row
//                         count, key and columns, what was left out and why
//   summary.json / .txt   date, counts per record type, money totals per currency
//   data/<table>.json     { table, workspace_id, count, key_columns, columns, rows }
//   files.json            every stored file: bucket, name, size, type, dates
//   records.xlsx          the same records, one sheet per record type
// Every part carries workspace_id, so a later per-agency backup keeps the same format.
// Since workspaces step 3 (20270122000000_workspace_columns.sql) every business row has its
// own workspace_id column too: it is in the JSON, and in each record sheet of the Excel file.
// A backup made before that has none; the restore then puts every row in workspace 1.
import { buildXlsx, zip } from "./xlsx.js";
import { payslipFigures } from "@/lib/payroll";
import { proposalValue } from "@/lib/proposals";

export const BACKUP_FORMAT = "agency-os-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_MIGRATION = "20270120000000_backups.sql";
export const DEFAULT_WORKSPACE_ID = "default";
export const BACKUP_REMIND_AFTER_DAYS = 7;
export const PAGE_SIZE = 1000;
/** Stored files per part: about this many bytes (one larger file gets a part of its own). */
export const FILE_PART_BYTES = 200 * 1024 * 1024;

// Excel keeps at most this many characters in a cell; the JSON keeps the whole value.
const EXCEL_CELL_LIMIT = 32000;

/**
 * Field names that would hold a secret. The database never sends one (logins, link codes,
 * invitations and sessions are in tables a backup does not read); this is a second check
 * on what people typed into records. A field with such a name is taken out and listed.
 */
export const SECRET_FIELD = /(^|[_\-\s])(password|passwd|passcode|secret|token|api[_\-\s]?key|apikey|private[_\-\s]?key|access[_\-\s]?key|signing[_\-\s]?key|service[_\-\s]?role)s?($|[_\-\s])/i;

/** Whether a field name looks like it holds a secret (snake_case, camelCase or words). */
export const isSecretField = (key) => SECRET_FIELD.test(String(key).replace(/([a-z0-9])([A-Z])/g, "$1_$2"));

/** Money each record type holds: the amount of one record, in its own currency. */
const MONEY = {
  Invoice: { label: "Invoices", amount: (r) => r.total_amount ?? r.total ?? r.amount },
  Income: { label: "Income received", amount: (r) => r.amount },
  Expense: { label: "Expenses", amount: (r) => r.amount },
  Proposal: { label: "Proposals", amount: (r) => proposalValue(r) },
  Payslip: { label: "Payslips (net pay)", amount: (r) => payslipFigures(r).net },
  SalaryAdvance: { label: "Salary advances", amount: (r) => r.amount },
  RecurringInvoice: { label: "Recurring invoices (each)", amount: (r) => r.total_amount ?? r.total ?? r.amount },
  RecurringExpense: { label: "Recurring expenses (each)", amount: (r) => r.amount },
};

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export class BackupError extends Error {
  constructor(message, { technical = "" } = {}) {
    super(message);
    this.name = "BackupError";
    this.technical = technical;
  }
}

// --- Reading --------------------------------------------------------------------------------

/** Every page of a paged backup function, until `next` is null. */
async function readAllPages(rpc, name, args, onPage) {
  const rows = [];
  let after = null;
  for (let page = 0; ; page += 1) {
    const result = await rpc(name, { ...args, p_after: after, p_limit: PAGE_SIZE });
    if (!result || !Array.isArray(result.rows)) throw new BackupError(`The database gave an unreadable answer for ${args.p_table || "the file list"}.`);
    rows.push(...result.rows);
    onPage?.(rows.length);
    if (result.next == null) return rows;
    if (result.next === after) throw new BackupError(`Reading ${args.p_table || "the file list"} did not move on (page ${page + 1}).`);
    after = result.next;
  }
}

/**
 * Takes secret-looking text fields out of one value (deeply); lists each path it took out.
 * Only text can be a secret: a switch such as email_password_enabled (true) is kept.
 */
export function withoutSecrets(value, path, removed) {
  if (Array.isArray(value)) return value.map((item, index) => withoutSecrets(item, `${path}[${index}]`, removed));
  if (!value || typeof value !== "object") return value;
  const clean = {};
  for (const [key, inner] of Object.entries(value)) {
    if (isSecretField(key) && typeof inner === "string" && inner !== "") { removed.push(`${path}.${key}`); continue; }
    clean[key] = withoutSecrets(inner, `${path}.${key}`, removed);
  }
  return clean;
}

const rowLabel = (table, row) => `${row.entity}/${row.record_id}`;

/**
 * Reads every record and the stored-file list. Throws BackupError when anything is
 * missing, or the counts at the start and the end differ from what was read.
 * @param rpc (name, args) => data; throws on an error.
 */
export async function collectRecords({ rpc, workspaceId = DEFAULT_WORKSPACE_ID, onProgress }) {
  const start = await rpc("backup_start", { p_kind: "records", p_workspace: workspaceId });
  if (!start?.run_id || !Array.isArray(start.tables) || !start.tables.length) throw new BackupError("The database did not start the backup.");
  try {
    return await readEverything({ rpc, start, onProgress });
  } catch (error) {
    // So the caller can record this run as failed.
    if (error && typeof error === "object") error.runId = start.run_id;
    throw error;
  }
}

async function readEverything({ rpc, start, onProgress }) {
  const tables = {};
  const removed = [];
  const totalRows = start.tables.reduce((sum, table) => sum + Number(table.count || 0), 0);
  let doneRows = 0;
  for (const table of start.tables) {
    onProgress?.({ step: "records", table: table.name, done: doneRows, total: totalRows });
    const rows = await readAllPages(rpc, "backup_page", { p_table: table.name }, (n) => onProgress?.({ step: "records", table: table.name, done: doneRows + n, total: totalRows }));
    doneRows += rows.length;
    // The database names every column it sends; what people typed into records (payload)
    // is checked once more for pasted secrets.
    tables[table.name] = table.name === "agency_records"
      ? rows.map((row) => ({ ...row, payload: withoutSecrets(row.payload, `${table.name}:${rowLabel(table.name, row)}.payload`, removed) }))
      : rows;
  }
  onProgress?.({ step: "files", done: 0, total: Number(start.files?.count || 0) });
  const files = await readAllPages(rpc, "backup_file_page", {}, (n) => onProgress?.({ step: "files", done: n, total: Number(start.files?.count || 0) }));
  const end = await rpc("backup_counts", {});

  const problems = [];
  for (const table of start.tables) {
    const read = tables[table.name].length;
    const atEnd = Number(end?.tables?.[table.name]);
    if (read !== Number(table.count) || read !== atEnd) problems.push(`${table.name}: ${table.count} at the start, ${read} read, ${Number.isFinite(atEnd) ? atEnd : "?"} at the end`);
    const keys = new Set(tables[table.name].map((row) => JSON.stringify((table.key_columns || []).map((column) => row[column]))));
    if (keys.size !== read) problems.push(`${table.name}: ${read - keys.size} row(s) read twice`);
  }
  if (files.length !== Number(start.files?.count) || files.length !== Number(end?.files?.count)) {
    problems.push(`stored files: ${start.files?.count} at the start, ${files.length} listed, ${end?.files?.count ?? "?"} at the end`);
  }
  if (problems.length) {
    throw new BackupError("Records changed or could not all be read while the backup ran, so it is not complete. Nothing was downloaded. Try again in a quiet moment.", { technical: problems.join("; ") });
  }
  return { start, tables, files, removed };
}

// --- The summary ------------------------------------------------------------------------------

/** Money totals from business records: { Invoice: { label, count, totals: { INR: 123.45 } } }. */
export function moneyTotals(records, workspaceCurrency = "INR") {
  const result = {};
  for (const row of records || []) {
    const kind = MONEY[row.entity];
    if (!kind) continue;
    const payload = row.payload || {};
    const currency = payload.currency || workspaceCurrency;
    const entry = result[row.entity] || (result[row.entity] = { label: kind.label, count: 0, totals: {} });
    entry.count += 1;
    entry.totals[currency] = round2((entry.totals[currency] || 0) + finite(kind.amount(payload)));
  }
  return result;
}

/** Rows per record type: agency_records by entity, other tables by name. */
export function recordCounts(tables) {
  const entities = {};
  for (const row of tables.agency_records || []) entities[row.entity] = (entities[row.entity] || 0) + 1;
  const other = {};
  for (const [name, rows] of Object.entries(tables)) if (name !== "agency_records") other[name] = rows.length;
  return { entities: sortKeys(entities), tables: sortKeys(other) };
}

const sortKeys = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));

export function workspaceCurrencyOf(tables) {
  const settings = (tables.agency_records || []).find((row) => row.entity === "WorkspaceSettings");
  return settings?.payload?.default_currency || "INR";
}

export function buildSummary({ tables, files, createdAt, createdBy, workspace }) {
  const currency = workspaceCurrencyOf(tables);
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    workspace,
    created_at: createdAt,
    created_by: createdBy,
    workspace_currency: currency,
    total_rows: Object.values(tables).reduce((sum, rows) => sum + rows.length, 0),
    counts: recordCounts(tables),
    money: moneyTotals(tables.agency_records, currency),
    files: { count: files.length, bytes: files.reduce((sum, file) => sum + finite(file.size), 0) },
  };
}

export function summaryText(summary, { leftOut = [], removed = [] } = {}) {
  const lines = [
    "Agency OS backup",
    `Workspace: ${summary.workspace.name} (${summary.workspace.id})`,
    `Made: ${summary.created_at} by ${summary.created_by.email || summary.created_by.id}`,
    `Rows in all: ${summary.total_rows}`,
    "",
    "Records per type:",
    ...Object.entries(summary.counts.entities).map(([name, n]) => `  ${name}: ${n}`),
    "",
    "Other tables:",
    ...Object.entries(summary.counts.tables).map(([name, n]) => `  ${name}: ${n}`),
    "",
    "Money totals (each in its own currency, never converted):",
    ...(Object.keys(summary.money).length
      ? Object.values(summary.money).map((entry) => `  ${entry.label} (${entry.count}): ${Object.entries(entry.totals).map(([code, total]) => `${code} ${total.toFixed(2)}`).join(", ")}`)
      : ["  none"]),
    "",
    `Stored files: ${summary.files.count} (${summary.files.bytes} bytes). Their list is in files.json; the files themselves are a separate download.`,
    "",
    "Not in this backup, on purpose:",
    "  logins and passwords, API keys, email provider keys, sessions",
    ...leftOut.map((item) => `  ${item.name}: ${item.reason}`),
  ];
  if (removed.length) lines.push("", "Fields taken out because their names look like secrets:", ...removed.map((path) => `  ${path}`));
  return `${lines.join("\n")}\n`;
}

// --- The Excel file ---------------------------------------------------------------------------

function excelCell(value) {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > EXCEL_CELL_LIMIT ? `${text.slice(0, EXCEL_CELL_LIMIT)} …(cut here; the whole value is in the JSON)` : text;
}

function tableSheet(name, rows, firstColumns = []) {
  const columns = [...new Set([...firstColumns, ...rows.flatMap((row) => Object.keys(row))])];
  return {
    name,
    rows: [columns.map((column) => ({ value: column, bold: true })), ...rows.map((row) => columns.map((column) => excelCell(row[column])))],
    widths: columns.map(() => 20),
  };
}

export function backupWorkbook({ summary, tables, files, leftOut = [] }) {
  const sheets = [{
    name: "Summary",
    widths: [34, 18, 18],
    rows: [
      [{ value: "Agency OS backup", bold: true }],
      ["Workspace", `${summary.workspace.name} (${summary.workspace.id})`],
      ["Made", summary.created_at],
      ["Made by", summary.created_by.email || summary.created_by.id],
      ["Keep this file safe", "It holds private data such as salaries, bank details and client contacts."],
      [],
      [{ value: "Record type", bold: true }, { value: "Rows", bold: true }],
      ...Object.entries(summary.counts.entities).map(([name, n]) => [name, { value: n, style: "whole" }]),
      ...Object.entries(summary.counts.tables).map(([name, n]) => [name, { value: n, style: "whole" }]),
      [],
      [{ value: "Money", bold: true }, { value: "Currency", bold: true }, { value: "Total", bold: true }],
      ...Object.values(summary.money).flatMap((entry) => Object.entries(entry.totals).map(([code, total]) => [`${entry.label} (${entry.count})`, code, { value: total, style: "decimal" }])),
      [],
      [{ value: "Left out on purpose", bold: true }],
      ["Logins, passwords, keys, sessions", "never read by a backup"],
      ...leftOut.map((item) => [item.name, item.reason]),
    ],
  }];
  const byEntity = new Map();
  for (const row of tables.agency_records || []) {
    if (!byEntity.has(row.entity)) byEntity.set(row.entity, []);
    byEntity.get(row.entity).push({ record_id: row.record_id, ...(row.workspace_id ? { workspace_id: row.workspace_id } : {}), created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by, ...(row.payload || {}) });
  }
  for (const entity of [...byEntity.keys()].sort()) sheets.push(tableSheet(entity, byEntity.get(entity), ["record_id"]));
  for (const name of Object.keys(tables).sort()) if (name !== "agency_records") sheets.push(tableSheet(name, tables[name]));
  sheets.push(tableSheet("Stored files", files, ["bucket", "name", "size", "type"]));
  return buildXlsx(sheets);
}

// --- The ZIP ----------------------------------------------------------------------------------

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const stamp = (iso) => iso.slice(0, 16).replace("T", "-").replace(":", "");

export const README = `Agency OS backup

KEEP THIS FILE SAFE. It holds private business data: salaries and payslips, bank
details, client contacts, invoices and money totals. Store it where only the agency's
admins can open it, and never send it by email or chat.

What is inside: manifest.json (what this backup holds), summary.txt (counts and money
totals), data/*.json (every record, exactly as stored), files.json (the list of stored
files) and records.xlsx (the same records to read in Excel).
Not inside: logins, passwords, API keys, email provider keys, invitation and request
link codes, and sessions. The stored files themselves are a separate download.
`;

/** The records backup as ZIP bytes, with its summary and file name. */
export function buildRecordsZip(collected, { createdAt, createdBy, workspaceName = "Agency OS", source = {} }) {
  const { start, tables, files, removed } = collected;
  const workspace = { id: start.workspace_id || DEFAULT_WORKSPACE_ID, name: workspaceName };
  const summary = buildSummary({ tables, files, createdAt, createdBy, workspace });
  const leftOut = start.left_out || [];
  const manifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    kind: "records",
    complete: true,
    workspace,
    run_id: start.run_id,
    created_at: createdAt,
    created_by: createdBy,
    source,
    tables: start.tables.map((table) => ({ name: table.name, count: tables[table.name].length, file: `data/${table.name}.json`, key_columns: table.key_columns, columns: table.columns })),
    files: { count: files.length, file: "files.json" },
    left_out: leftOut,
    removed_fields: removed,
  };
  const entries = [
    { name: "README.txt", data: README },
    { name: "manifest.json", data: json(manifest) },
    { name: "summary.json", data: json(summary) },
    { name: "summary.txt", data: summaryText(summary, { leftOut, removed }) },
    ...start.tables.map((table) => ({
      name: `data/${table.name}.json`,
      data: json({ format: BACKUP_FORMAT, table: table.name, workspace_id: workspace.id, count: tables[table.name].length, key_columns: table.key_columns, columns: table.columns, rows: tables[table.name] }),
    })),
    { name: "files.json", data: json({ format: BACKUP_FORMAT, workspace_id: workspace.id, count: files.length, files }) },
    { name: "records.xlsx", data: backupWorkbook({ summary, tables, files, leftOut }) },
  ];
  return { bytes: zip(entries), summary, manifest, fileName: `agency-os-backup-${workspace.id}-${stamp(createdAt)}.zip` };
}

/** What backup_finish keeps: counts and money totals, no records. */
const runSummary = (summary) => ({ total_rows: summary.total_rows, counts: summary.counts, money: summary.money, files: summary.files });

/**
 * Reads, checks, builds and records one records backup. On any failure the run is
 * recorded as failed and the error is thrown: no ZIP is returned.
 */
export async function makeRecordsBackup({ rpc, createdBy, workspaceName, source, now = () => new Date(), onProgress }) {
  let runId = null;
  try {
    const collected = await collectRecords({ rpc, onProgress: (progress) => onProgress?.(progress) });
    runId = collected.start.run_id;
    onProgress?.({ step: "building" });
    const built = buildRecordsZip(collected, { createdAt: now().toISOString(), createdBy, workspaceName, source });
    await rpc("backup_finish", { p_run: runId, p_complete: true, p_summary: runSummary(built.summary), p_error: "" });
    return built;
  } catch (error) {
    runId = runId || error?.runId || null;
    if (runId) await rpc("backup_finish", { p_run: runId, p_complete: false, p_summary: {}, p_error: String(error?.technical || error?.message || error) }).catch(() => {});
    throw error;
  }
}

// --- Stored files, in parts -------------------------------------------------------------------

/** Groups files into parts of about `limit` bytes, in list order. */
export function fileParts(files, limit = FILE_PART_BYTES) {
  const parts = [];
  let current = [];
  let size = 0;
  for (const file of files) {
    const bytes = finite(file.size);
    if (current.length && size + bytes > limit) { parts.push(current); current = []; size = 0; }
    current.push(file);
    size += bytes;
  }
  if (current.length) parts.push(current);
  return parts;
}

/** A safe path inside the ZIP for a stored file (no "..", no leading "/"). */
export const zipPathOf = (file) => `files/${file.bucket}/${String(file.name).split("/").filter((part) => part && part !== "." && part !== "..").join("/")}`;

/**
 * Downloads every stored file into ZIP parts. `download(bucket, name)` returns the bytes;
 * `savePart({ bytes, fileName, index, count })` is called as each part is ready.
 * Stops at the first file that cannot be downloaded, and says which parts were saved.
 */
export async function makeFilesBackup({ rpc, download, savePart, createdBy, partBytes = FILE_PART_BYTES, now = () => new Date(), onProgress, workspaceId = DEFAULT_WORKSPACE_ID }) {
  const start = await rpc("backup_start", { p_kind: "files", p_workspace: workspaceId });
  const runId = start?.run_id;
  let saved = 0;
  try {
    const files = await readAllPages(rpc, "backup_file_page", {});
    if (files.length !== Number(start.files?.count)) throw new BackupError(`Files were added or removed while the list was read (${start.files?.count} counted, ${files.length} listed). Try again.`);
    const parts = fileParts(files, partBytes);
    const totalBytes = files.reduce((sum, file) => sum + finite(file.size), 0);
    const createdAt = now().toISOString();
    let doneFiles = 0;
    let doneBytes = 0;
    onProgress?.({ part: parts.length ? 1 : 0, parts: parts.length, doneFiles, totalFiles: files.length, doneBytes, totalBytes });
    for (const [index, part] of parts.entries()) {
      const entries = [];
      for (const file of part) {
        let data;
        try {
          data = await download(file.bucket, file.name);
        } catch (error) {
          throw new BackupError(`${file.bucket}/${file.name} could not be downloaded, so the file backup stopped.${saved ? ` Parts 1–${saved} of ${parts.length} were saved and are complete; the rest are not.` : " No part was saved."}`, { technical: String(error?.message || error) });
        }
        entries.push({ name: zipPathOf(file), data });
        doneFiles += 1;
        doneBytes += finite(file.size);
        onProgress?.({ part: index + 1, parts: parts.length, doneFiles, totalFiles: files.length, doneBytes, totalBytes });
      }
      const manifest = { format: BACKUP_FORMAT, format_version: BACKUP_FORMAT_VERSION, kind: "files", workspace_id: workspaceId, run_id: runId, created_at: createdAt, created_by: createdBy, part: index + 1, parts: parts.length, files: part.map((file) => ({ ...file, path: zipPathOf(file) })) };
      const fileName = `agency-os-files-${workspaceId}-${stamp(createdAt)}-part-${index + 1}-of-${parts.length}.zip`;
      await savePart({ bytes: zip([{ name: "part-manifest.json", data: json(manifest) }, ...entries]), fileName, index: index + 1, count: parts.length });
      saved += 1;
    }
    await rpc("backup_finish", { p_run: runId, p_complete: true, p_summary: { files: { count: files.length, bytes: totalBytes }, parts: parts.length }, p_error: "" });
    return { files: files.length, bytes: totalBytes, parts: parts.length };
  } catch (error) {
    if (runId) await rpc("backup_finish", { p_run: runId, p_complete: false, p_summary: { parts_saved: saved }, p_error: String(error?.technical || error?.message || error) }).catch(() => {});
    throw error;
  }
}

// --- Reminders --------------------------------------------------------------------------------

/** Whole days since the last complete backup, or null when there has been none. */
export function daysSinceBackup(lastFinishedAt, now = new Date()) {
  if (!lastFinishedAt) return null;
  const then = new Date(lastFinishedAt);
  if (Number.isNaN(then.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - then.getTime()) / 86400000));
}

export function backupIsDue(lastFinishedAt, now = new Date()) {
  const days = daysSinceBackup(lastFinishedAt, now);
  return days == null || days >= BACKUP_REMIND_AFTER_DAYS;
}
