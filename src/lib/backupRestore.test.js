// Backup and restore, end to end, on a real Postgres set up exactly as the test copy is
// (supabase/test-copy/setup.sql, the six test logins, sample-data.sql), plus Malayalam
// text, the rupee sign, secrets that must stay out, stored files and 5,000 more records.
// Back up as the admin (the page's own code, through the database functions), clear,
// restore with the SQL that scripts/restore-test-copy.mjs writes, then compare.
// With BACKUP_PROOF_FILE set, the comparison is also written to that file.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { as, attempt, migratedDatabase, supabaseDatabase } from "@/test/pgDatabase";
import { TEST_COPY_DIR, migrationTables } from "../../scripts/testCopy.mjs";
import { LIVE_REF, NEVER_RESTORED, TEST_REF, buildRestoreSql, checkProjectRef, readBackup, readZip } from "../../scripts/restoreTestCopy.mjs";
import { BackupError, isSecretField, backupIsDue, collectRecords, daysSinceBackup, fileParts, makeFilesBackup, makeRecordsBackup, moneyTotals, recordCounts, zipPathOf } from "@/lib/backup";

const SLOW = 300000;
const SETUP = readFileSync(resolve(TEST_COPY_DIR, "setup.sql"), "utf8");
const SAMPLE = readFileSync(resolve(TEST_COPY_DIR, "sample-data.sql"), "utf8");
const TEST_LOGINS = ["test-admin", "test-manager", "test-staff1", "test-staff2", "test-customer1", "test-customer2"];
const MALAYALAM = "തിരുവനന്തപുരം ഡിസൈൻ സ്റ്റുഡിയോ";
const RUPEE_NOTE = "₹1,25,000.50 അഡ്വാൻസ് ലഭിച്ചു";
const LINK_CODE = "a".repeat(32) + "b".repeat(32);
const EXTRA = 5000;

const proof = [];
const note = (...lines) => proof.push(...(lines.length ? lines : [""]));

/** The database functions, called the way supabase.rpc calls them, as this person. */
function rpcAs(db, personId) {
  return async (name, args = {}) => {
    await as(db, personId);
    const keys = Object.keys(args);
    const values = keys.map((key) => (args[key] && typeof args[key] === "object" ? JSON.stringify(args[key]) : args[key] ?? null));
    const { rows } = await db.query(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as result`, values);
    return rows[0].result;
  };
}

const text = (bytes) => Buffer.from(bytes).toString("utf8");
const allText = (zipBytes) => [...readZip(zipBytes).values()].map(text).join("\n");

async function ownerRun(db, sql) {
  await as(db, null);
  try {
    await db.exec(sql);
    return "";
  } catch (error) {
    await db.exec("rollback").catch(() => {});
    return error.message;
  }
}

async function testCopy() {
  const db = await supabaseDatabase();
  await db.exec(SETUP);
  for (const name of TEST_LOGINS) {
    await db.query("insert into auth.users (email, email_confirmed_at, raw_app_meta_data) values ($1, now(), '{\"provider\":\"email\"}')", [`${name}@example.com`]);
  }
  await db.exec(SAMPLE);
  const { rows } = await db.query("select email, id from auth.users");
  return { db, ids: Object.fromEntries(rows.map((row) => [row.email.split("@")[0], row.id])) };
}

describe("backup and restore on the test copy", () => {
  let db;
  let ids;
  let backup;
  let before;

  beforeAll(async () => {
    ({ db, ids } = await testCopy());
    await as(db, null);
    // Malayalam, the rupee sign, money with paise, a payslip, secrets and stored files.
    await db.query(`insert into public.agency_records (entity, record_id, payload, created_by) values
      ('Client', 'ml-client', jsonb_build_object('id', 'ml-client', 'company_name', $1::text, 'notes', $2::text, 'email', 'ml@example.com', 'sample_group', 'A'), $3),
      ('Income', 'ml-income', jsonb_build_object('id', 'ml-income', 'client_id', 'ml-client', 'amount', 125000.5, 'currency', 'INR', 'description', $2::text, 'date_received', '2026-12-30'), $3),
      ('Payslip', 'ml-slip', jsonb_build_object('id', 'ml-slip', 'person_key', 'ml-person', 'person_name', $1::text, 'month', '2026-12', 'base_salary', 42000, 'bonus', 8000.25, 'pf', 1800, 'status', 'draft', 'currency', 'INR'), $3),
      ('Lead', 'secret-lead', jsonb_build_object('id', 'secret-lead', 'name', 'Lead with pasted keys', 'api_key', 'sk_live_DO_NOT_KEEP', 'notes', 'kept', 'extra', jsonb_build_object('password', 'hunter2-DO-NOT-KEEP', 'city', 'Kochi')), $3)`,
    [MALAYALAM, RUPEE_NOTE, ids["test-admin"]]);
    await db.query("insert into public.client_request_links (client_id, code, created_by) values ('ml-client', $1, $2)", [LINK_CODE, ids["test-admin"]]);
    await db.query("insert into public.staff_invitations (email, role, invited_by, expires_at) values ('invitee@example.com', 'user', $1, now() + interval '2 days')", [ids["test-admin"]]);
    await db.query(`insert into storage.objects (bucket_id, name, metadata) values
      ('agency-files', 'Task/sample-a-task-1/u1/brief.pdf', '{"size": 1200, "mimetype": "application/pdf"}'),
      ('agency-files', 'Task/sample-a-task-1/u1/ലോഗോ.png', '{"size": 3400, "mimetype": "image/png"}'),
      ('agency-branding', 'logo.png', '{"size": 900, "mimetype": "image/png"}')`);
    // 5,000 more records: invoices and expenses with paise, clients with Malayalam names.
    await db.query(`insert into public.agency_records (entity, record_id, payload, created_by)
      select case n % 3 when 0 then 'Invoice' when 1 then 'Expense' else 'Client' end, 'bulk-' || n,
        case n % 3
          when 0 then jsonb_build_object('id', 'bulk-' || n, 'invoice_number', 'BULK/' || n, 'client_id', 'sample-a-client-1', 'status', 'draft', 'total_amount', round((n * 10.37)::numeric, 2), 'currency', 'INR', 'issue_date', '2026-12-01')
          when 1 then jsonb_build_object('id', 'bulk-' || n, 'category', 'software', 'description', 'ചെലവ് ' || n || ' ₹', 'amount', round((n * 3.11)::numeric, 2), 'currency', 'INR', 'date_incurred', '2026-12-02', 'status', 'approved')
          else jsonb_build_object('id', 'bulk-' || n, 'company_name', $1::text || ' ' || n, 'email', 'bulk' || n || '@example.com')
        end, $2
      from generate_series(1, ${EXTRA}) as n`, [MALAYALAM, ids["test-admin"]]);

    const started = Date.now();
    backup = await makeRecordsBackup({
      rpc: rpcAs(db, ids["test-admin"]),
      createdBy: { id: ids["test-admin"], email: "test-admin@example.com" },
      workspaceName: "Sample agency",
      source: { project_ref: TEST_REF },
      now: () => new Date("2026-12-31T09:30:00Z"),
    });
    before = readBackup(backup.bytes);
    note(`Backup made in ${Date.now() - started} ms: ${backup.fileName}, ${backup.bytes.length} bytes, ${backup.summary.total_rows} rows.`);
  }, SLOW);

  it("reads every row of every backed-up table, with no 200 (or any) limit", async () => {
    await as(db, null);
    for (const table of before.tables) {
      const { rows } = await db.query(`select count(*)::int as n from public.${table.name}`);
      expect(table.rows.length, table.name).toBe(rows[0].n);
    }
    const records = before.tables.find((table) => table.name === "agency_records");
    expect(records.rows.length).toBeGreaterThan(EXTRA + 50);
  });

  it("every table in the database is either backed up or left out on purpose", () => {
    const covered = [...before.tables.map((table) => table.name), ...NEVER_RESTORED].sort();
    expect(covered).toEqual(migrationTables());
  });

  it("never holds passwords, keys, link codes, invitations or sessions", () => {
    const everything = allText(backup.bytes);
    expect(everything).not.toContain(LINK_CODE);
    expect(everything).not.toContain("sk_live_DO_NOT_KEEP");
    expect(everything).not.toContain("hunter2-DO-NOT-KEEP");
    expect(everything).not.toContain("invitee@example.com");
    expect(everything).not.toMatch(/encrypted_password|refresh_token|service_role_key/);
    const names = [...readZip(backup.bytes).keys()];
    for (const table of NEVER_RESTORED) expect(names).not.toContain(`data/${table}.json`);
    expect([...backup.manifest.removed_fields].sort()).toEqual(["agency_records:Lead/secret-lead.payload.api_key", "agency_records:Lead/secret-lead.payload.extra.password"]);
    const lead = before.tables.find((t) => t.name === "agency_records").rows.find((row) => row.record_id === "secret-lead");
    expect(lead.payload.extra.city).toBe("Kochi");
    expect(["api_key", "stripeSecret", "token_hash", "smtpPassword", "Access Key"].every(isSecretField)).toBe(true);
    expect(["stripe_session_id", "payment_intent", "company_name", "secretary"].some(isSecretField)).toBe(false);
    // Settings switches with such names are kept: only text can be a secret.
    const settings = before.tables.find((t) => t.name === "auth_security_settings").rows;
    expect(settings.every((row) => typeof row.email_password_enabled === "boolean")).toBe(true);
  });

  it("holds the JSON, a readable Excel file, the stored-file list and a summary with counts and money", () => {
    const files = readZip(backup.bytes);
    expect([...files.keys()]).toEqual(expect.arrayContaining(["README.txt", "manifest.json", "summary.json", "summary.txt", "files.json", "records.xlsx", "data/agency_records.json"]));
    expect(backup.manifest.workspace).toEqual({ id: "default", name: "Sample agency" });
    expect(JSON.parse(text(files.get("data/agency_records.json"))).workspace_id).toBe("default");
    const listed = JSON.parse(text(files.get("files.json")));
    expect(listed.files.map((file) => file.name)).toContain("Task/sample-a-task-1/u1/ലോഗോ.png");
    expect(listed.count).toBe(3);
    const summary = text(files.get("summary.txt"));
    expect(summary).toContain("Made: 2026-12-31T09:30:00.000Z by test-admin@example.com");
    expect(summary).toMatch(/Invoice: \d+/);
    expect(summary).toMatch(/Payslips \(net pay\) \(1\): INR 48200\.25/);
    expect(text(files.get("README.txt"))).toContain("KEEP THIS FILE SAFE");
    // The workbook keeps Malayalam and ₹ as text.
    const sheets = [...readZip(files.get("records.xlsx")).entries()].filter(([name]) => name.startsWith("xl/worksheets/")).map(([, data]) => text(data)).join("");
    expect(sheets).toContain(MALAYALAM);
    expect(sheets).toContain(RUPEE_NOTE);
  });

  it("records who made the backup and when, in the database", async () => {
    await as(db, null);
    const { rows } = await db.query("select kind, status, started_by, started_by_email, finished_at is not null as finished, summary from public.backup_runs");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "records", status: "complete", started_by: ids["test-admin"], started_by_email: "test-admin@example.com", finished: true });
    expect(rows[0].summary.total_rows).toBe(backup.summary.total_rows);
  });

  it("clear, restore, compare: counts, money totals, 5 random records, Malayalam and ₹ all come back", async () => {
    const sql = buildRestoreSql(before);
    // Clear: every backed-up table emptied.
    expect(await ownerRun(db, `set session_replication_role = replica; ${before.tables.map((t) => `delete from public.${t.name};`).join(" ")} set session_replication_role = origin;`)).toBe("");
    await as(db, null);
    const cleared = await db.query("select count(*)::int as n from public.agency_records");
    expect(cleared.rows[0].n).toBe(0);
    note(`Cleared: agency_records has ${cleared.rows[0].n} rows.`);

    const started = Date.now();
    expect(await ownerRun(db, sql)).toBe("");
    note(`Restored in ${Date.now() - started} ms from a ${Math.round(sql.length / 1024)} KB SQL file.`);

    const after = await collectRecords({ rpc: rpcAs(db, ids["test-admin"]) });
    const beforeTables = Object.fromEntries(before.tables.map((t) => [t.name, t.rows]));

    const countsBefore = recordCounts(beforeTables);
    const countsAfter = recordCounts(after.tables);
    expect(countsAfter).toEqual(countsBefore);
    note("", "Counts per record type (before = after):");
    for (const [name, n] of Object.entries(countsBefore.entities)) note(`  ${name}: ${n} = ${countsAfter.entities[name]}`);
    for (const [name, n] of Object.entries(countsBefore.tables)) note(`  ${name}: ${n} = ${countsAfter.tables[name]}`);

    const moneyBefore = moneyTotals(beforeTables.agency_records);
    const moneyAfter = moneyTotals(after.tables.agency_records);
    expect(moneyAfter).toEqual(moneyBefore);
    note("", "Money totals (before = after):");
    for (const [entity, entry] of Object.entries(moneyBefore)) note(`  ${entity} (${entry.count}): ${Object.entries(entry.totals).map(([c, v]) => `${c} ${v.toFixed(2)}`).join(", ")} = ${Object.entries(moneyAfter[entity].totals).map(([c, v]) => `${c} ${v.toFixed(2)}`).join(", ")}`);

    // Every row of every table is the same, field for field.
    for (const [name, rows] of Object.entries(beforeTables)) expect(after.tables[name], name).toEqual(rows);

    // 5 random records (a fixed seed, so a failure can be repeated).
    let seed = 20261231;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const records = beforeTables.agency_records;
    note("", "5 random records (before = after):");
    for (let i = 0; i < 5; i += 1) {
      const pick = records[Math.floor(random() * records.length)];
      const back = after.tables.agency_records.find((row) => row.entity === pick.entity && row.record_id === pick.record_id);
      expect(back).toEqual(pick);
      note(`  ${pick.entity}/${pick.record_id}: ${JSON.stringify(pick.payload).slice(0, 110)}… identical: ${JSON.stringify(back) === JSON.stringify(pick)}`);
    }

    await as(db, null);
    const { rows } = await db.query("select payload ->> 'company_name' as name, (select payload ->> 'description' from public.agency_records where record_id = 'ml-income') as note from public.agency_records where record_id = 'ml-client'");
    expect(rows[0]).toEqual({ name: MALAYALAM, note: RUPEE_NOTE });
    note("", `Malayalam and ₹ after restore: "${rows[0].name}", "${rows[0].note}"`);
    const extraBack = after.tables.agency_records.filter((row) => row.record_id.startsWith("bulk-") && ["Invoice", "Expense", "Client"].includes(row.entity)).length;
    expect(extraBack).toBe(EXTRA);
    note(`The ${EXTRA} extra records: ${extraBack} back (and the portal profile the app makes for each new client).`);

    // The app's rules work again after the restore: staff still cannot read payslips.
    await as(db, ids["test-staff1"]);
    const staffView = await db.query("select count(*)::int as n from public.agency_records where entity = 'Payslip'");
    expect(staffView.rows[0].n).toBe(0);
    // And the things a backup leaves out were not touched by the restore.
    await as(db, null);
    const kept = await db.query("select (select count(*)::int from public.client_request_links) as links, (select count(*)::int from public.staff_invitations) as invites");
    expect(kept.rows[0]).toEqual({ links: 1, invites: 1 });
  }, SLOW);

  it("a second restore of the same backup changes nothing", async () => {
    const snapshot = async () => {
      await as(db, null);
      const { rows } = await db.query("select md5(string_agg(entity || record_id || payload::text, ',' order by entity, record_id)) as h from public.agency_records");
      return rows[0].h;
    };
    const first = await snapshot();
    expect(await ownerRun(db, buildRestoreSql(before))).toBe("");
    expect(await snapshot()).toBe(first);
  }, SLOW);

  it("only an active admin can back up; the check is in the database", async () => {
    for (const person of ["test-manager", "test-staff1", "test-customer1"]) {
      await as(db, ids[person]);
      for (const sql of ["select public.backup_start('records')", "select public.backup_page('agency_records')", "select public.backup_counts()", "select public.backup_file_page()"]) {
        const result = await attempt(db, sql);
        expect(result.error, `${person}: ${sql}`).toMatch(/Only an active admin can make a backup/);
      }
      const runs = await attempt(db, "select count(*)::int as n from public.backup_runs");
      expect(runs.rows?.[0]?.n ?? 0).toBe(0);
    }
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims', '', false)");
    await db.exec("set role anon");
    expect((await attempt(db, "select public.backup_start('records')")).error).toMatch(/permission denied/);
    await as(db, ids["test-admin"]);
    expect((await attempt(db, "select public.backup_page('client_request_links')")).error).toMatch(/does not read the table/);
    expect((await attempt(db, "select public.backup_page('staff_invitations')")).error).toMatch(/does not read the table/);
    expect((await attempt(db, "insert into public.backup_runs (kind, started_by) values ('records', auth.uid())")).error).toMatch(/permission denied/);
    expect((await attempt(db, "select public.backup_start('records', 'other-agency')")).error).toMatch(/Only the whole agency/);
    // An admin who has been switched off is refused too.
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'inactive' where id = $1", [ids["test-admin"]]);
    await as(db, ids["test-admin"]);
    expect((await attempt(db, "select public.backup_counts()")).error).toMatch(/Only an active admin/);
    await as(db, null);
    await db.query("update public.agency_profiles set status = 'active' where id = $1", [ids["test-admin"]]);
  });

  it("never gives an incomplete backup: a failed read or a changed count stops it, and the run is recorded as failed", async () => {
    const real = rpcAs(db, ids["test-admin"]);
    let pages = 0;
    const failing = async (name, args) => {
      if (name === "backup_page" && ++pages === 3) throw new Error("network went away");
      return real(name, args);
    };
    await expect(makeRecordsBackup({ rpc: failing, createdBy: { id: ids["test-admin"] } })).rejects.toThrow("network went away");

    const dropping = async (name, args) => {
      const result = await real(name, args);
      return name === "backup_page" && args.p_table === "agency_records" && !args.p_after ? { ...result, rows: result.rows.slice(1) } : result;
    };
    const error = await makeRecordsBackup({ rpc: dropping, createdBy: { id: ids["test-admin"] } }).catch((caught) => caught);
    expect(error).toBeInstanceOf(BackupError);
    expect(error.message).toMatch(/not complete\. Nothing was downloaded/);
    expect(error.technical).toMatch(/agency_records: \d+ at the start, \d+ read/);

    const changing = async (name, args) => {
      const result = await real(name, args);
      if (name === "backup_page" && args.p_table === "notifications") {
        await as(db, null);
        await db.query("insert into public.agency_records (entity, record_id, payload) values ('Task', 'added-while-reading', '{\"id\":\"added-while-reading\",\"title\":\"x\"}')");
      }
      return result;
    };
    const changed = await makeRecordsBackup({ rpc: changing, createdBy: { id: ids["test-admin"] } }).catch((caught) => caught);
    expect(changed.technical).toMatch(/agency_records: \d+ at the start, \d+ read, \d+ at the end/);
    await as(db, null);
    await db.query("delete from public.agency_records where record_id = 'added-while-reading'");

    const { rows } = await db.query("select status, error from public.backup_runs where status = 'failed' order by started_at");
    expect(rows.map((row) => row.status)).toEqual(["failed", "failed", "failed"]);
    expect(rows[0].error).toBe("network went away");
  });

  it("downloads the stored files in parts, with progress, and stops clearly when one fails", async () => {
    const saved = [];
    const progress = [];
    const result = await makeFilesBackup({
      rpc: rpcAs(db, ids["test-admin"]),
      download: async (bucket, name) => new TextEncoder().encode(`${bucket}:${name}`),
      savePart: async (part) => saved.push(part),
      createdBy: { id: ids["test-admin"] },
      partBytes: 2000,
      onProgress: (step) => progress.push(step),
    });
    expect(result).toEqual({ files: 3, bytes: 5500, parts: 3 });
    expect(saved.map((part) => part.fileName)).toEqual(expect.arrayContaining([expect.stringMatching(/part-1-of-3\.zip$/)]));
    const first = readZip(saved.find((part) => part.index === 2).bytes);
    expect(JSON.parse(text(first.get("part-manifest.json"))).files[0].path).toMatch(/^files\//);
    expect(progress.at(-1)).toMatchObject({ doneFiles: 3, totalFiles: 3, doneBytes: 5500, totalBytes: 5500 });

    const partial = [];
    const failed = await makeFilesBackup({
      rpc: rpcAs(db, ids["test-admin"]),
      download: async (bucket, name) => { if (name.includes("ലോഗോ")) throw new Error("403"); return new Uint8Array([1]); },
      savePart: async (part) => partial.push(part),
      createdBy: { id: ids["test-admin"] },
      partBytes: 2000,
    }).catch((caught) => caught);
    expect(failed.message).toMatch(/could not be downloaded, so the file backup stopped\. Parts 1–\d of 3 were saved and are complete; the rest are not\./);
    expect(fileParts([{ size: 5 }, { size: 500 }, { size: 5 }], 100).map((part) => part.length)).toEqual([1, 1, 1]);
    expect(zipPathOf({ bucket: "agency-files", name: "../../etc/x" })).toBe("files/agency-files/etc/x");
  });

  it("writes the proof", () => {
    note("", "Refusals:");
    for (const ref of [LIVE_REF, "abcdefghijklmnopqrst", ""]) {
      try { checkProjectRef(ref); note(`  ${ref}: NOT refused`); } catch (error) { note(`  project "${ref}": ${error.message}`); }
    }
    if (process.env.BACKUP_PROOF_FILE) writeFileSync(process.env.BACKUP_PROOF_FILE, `${proof.join("\n")}\n`);
    expect(proof.length).toBeGreaterThan(10);
  });
});

describe("the restore refuses before changing anything", () => {
  it("refuses the live project, any other project, and no project", () => {
    expect(() => checkProjectRef(LIVE_REF)).toThrow(/is the LIVE project/);
    expect(() => checkProjectRef("abcdefghijklmnopqrst")).toThrow(/is not the test project/);
    expect(() => checkProjectRef(undefined)).toThrow(/give the test project ID/);
    expect(() => checkProjectRef(TEST_REF)).not.toThrow();
  });

  it("refuses a backup that is incomplete, from the live project, or holds a table a backup never holds", async () => {
    const { zip } = await import("@/lib/xlsx");
    const manifest = (extra = {}) => ({ format: "agency-os-backup", format_version: 1, kind: "records", complete: true, workspace: { id: "default" }, tables: [{ name: "agency_records", count: 2, file: "data/agency_records.json", key_columns: ["entity", "record_id"], columns: ["entity", "record_id", "payload"] }], ...extra });
    const data = (rows) => JSON.stringify({ table: "agency_records", workspace_id: "default", count: 2, rows });
    const build = (m, rows = [{ entity: "A", record_id: "1" }, { entity: "A", record_id: "2" }]) => zip([{ name: "manifest.json", data: JSON.stringify(m) }, { name: "data/agency_records.json", data: data(rows) }]);
    expect(() => readBackup(build(manifest()))).not.toThrow();
    expect(() => readBackup(build(manifest(), [{ entity: "A", record_id: "1" }]))).toThrow(/should have 2 rows and has 1/);
    expect(() => readBackup(build(manifest({ complete: false })))).toThrow(/not marked complete/);
    expect(() => readBackup(build(manifest({ source: { project_ref: LIVE_REF } })))).toThrow(/made from the LIVE project/);
    expect(() => readBackup(build(manifest({ tables: [{ ...manifest().tables[0], name: "client_request_links" }] })))).toThrow(/which a backup never holds/);
    expect(() => readBackup(zip([{ name: "manifest.json", data: JSON.stringify(manifest()) }]))).toThrow(/has no data\/agency_records\.json/);
    expect(() => readBackup(new Uint8Array([1, 2, 3]))).toThrow(/not a ZIP file/);
  });

  it("the SQL refuses a database without the test-copy marker (as the live one is), and changes nothing", async () => {
    const db = await migratedDatabase();
    await as(db, null);
    await db.exec("insert into public.agency_records (entity, record_id, payload) values ('Client', 'live-like', '{\"id\":\"live-like\"}')");
    const count = async () => (await db.query("select count(*)::int as n from public.agency_records")).rows[0].n;
    const rowsBefore = await count();
    const sql = buildRestoreSql({ manifest: { workspace: { id: "default" } }, tables: [{ name: "agency_records", columns: ["entity", "record_id", "payload", "created_by", "created_at", "updated_at"], keys: ["entity", "record_id"], rows: [] }] });
    const error = await ownerRun(db, sql);
    expect(error).toMatch(/STOPPED: this is not the Agency OS test copy/);
    expect(await count()).toBe(rowsBefore);
    expect(rowsBefore).toBeGreaterThan(0);
  }, SLOW);

  it("the SQL refuses when a login the records belong to is missing, and changes nothing", async () => {
    const { db } = await testCopy();
    const missing = "00000000-0000-4000-8000-000000000001";
    const sql = buildRestoreSql({ manifest: { workspace: { id: "default" } }, tables: [{ name: "notification_settings", columns: ["user_id", "off_kinds", "updated_at"], keys: ["user_id"], rows: [{ user_id: missing, off_kinds: [], updated_at: "2026-12-31T00:00:00Z" }] }] });
    expect(await ownerRun(db, sql)).toMatch(new RegExp(`logins this project does not have \\(${missing}\\)`));
    const { rows } = await db.query("select count(*)::int as n from public.agency_records");
    expect(rows[0].n).toBeGreaterThan(40);
  }, SLOW);
});

describe("backup reminders", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  it("reminds when there has never been a backup, or the last is 7 or more days old", () => {
    expect(backupIsDue(null, now)).toBe(true);
    expect(backupIsDue("2026-12-25T12:00:01Z", now)).toBe(false);
    expect(backupIsDue("2026-12-24T12:00:00Z", now)).toBe(true);
    expect(daysSinceBackup("2026-12-30T11:00:00Z", now)).toBe(1);
  });
});
