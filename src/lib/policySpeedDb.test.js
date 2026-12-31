// The speed migration (20270126000000_policy_speed.sql): every access rule calls its
// no-argument role checks as (select …), once per query. These tests show it changes
// nothing anyone can see or do, and that it really is once per query.
//
// The comparison runs on ONE database: first before the migration, then after it, so the
// data and every id are the same in both runs. For each kind of person and each table in
// public (and storage.objects) it records the rows they see, and for every row whether
// they may change it, delete it, and add it back. Each try is undone straight away.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, as, attempt, supabaseDatabase } from "@/test/pgDatabase";
import { addEveryKind, appSaves, insertAs, record } from "@/test/workspaceScenario";

const SLOW = 600000;
const SPEED = "20270126000000_policy_speed.sql";
const sql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");
const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql")).sort();

/** Every migration before the speed migration. */
async function databaseBefore() {
  const db = await supabaseDatabase();
  for (const file of migrationFiles().filter((item) => item < SPEED)) await db.exec(sql(file));
  return db;
}

const query = async (db, text, params = []) => {
  await as(db, null);
  return (await db.query(text, params)).rows;
};

// The kinds of person asked for, plus two more the role checks tell apart.
const KINDS = ["admin", "manager", "staff", "owner", "second", "pending", "inactive", "unverified", "signedOut", "google", "noProfile"];

const claimsOf = (ids, kind) => (kind === "signedOut"
  ? { role: "anon", claims: { role: "anon" } }
  : { role: "authenticated", claims: { sub: ids[kind], role: "authenticated", app_metadata: { provider: kind === "google" ? "google" : "email" } } });

/** A test-only function: what one person can see, change, delete and add, table by table. */
const MATRIX_FUNCTION = `
create or replace function public.test_access_matrix(p_role text, p_claims text) returns setof text
language plpgsql as $fn$
declare
  t record;
  r record;
  read_cols text;
  update_col text;
  insert_cols text;
  n integer;
  i integer;
  seen text;
begin
  for t in
    select format('%I.%I', s.nspname, c.relname) as name, c.oid
    from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where c.relkind = 'r' and c.relrowsecurity
      and (s.nspname = 'public' or (s.nspname = 'storage' and c.relname = 'objects'))
      and c.relname not like 'test_%'
    order by 1
  loop
    select string_agg(format('%I', a.attname), ', ' order by a.attnum) filter (where has_column_privilege(p_role, t.oid, a.attname, 'SELECT')),
           (array_agg(format('%I', a.attname) order by a.attnum) filter (where has_column_privilege(p_role, t.oid, a.attname, 'UPDATE')))[1],
           string_agg(format('%I', a.attname), ', ' order by a.attnum) filter (where has_column_privilege(p_role, t.oid, a.attname, 'INSERT'))
      into read_cols, update_col, insert_cols
    from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '';

    -- Seen: the columns this person may read, of every row the rules let through.
    begin
      perform set_config('request.jwt.claims', p_claims, true);
      execute format('set local role %I', p_role);
      if read_cols is null then
        seen := 'no columns';
      else
        execute format('select coalesce(string_agg(x::text, E''\\n'' order by x::text), '''') from (select to_jsonb(y) as x from (select %s from %s) y) z', read_cols, t.name) into seen;
      end if;
      return next t.name || ' seen: ' || seen;
      raise exception 'undo' using errcode = 'TST01';
    exception
      when sqlstate 'TST01' then null;
      when others then return next t.name || ' seen: error ' || sqlstate;
    end;

    i := 0;
    for r in execute format('select ctid, to_jsonb(x) as row from %s x order by to_jsonb(x)::text', t.name) loop
      i := i + 1;
      -- Change: write a column back unchanged (USING and WITH CHECK both run).
      begin
        perform set_config('request.jwt.claims', p_claims, true);
        execute format('set local role %I', p_role);
        if update_col is null then
          n := -1;
        else
          execute format('update %s set %s = %s where ctid = $1', t.name, update_col, update_col) using r.ctid;
          get diagnostics n = row_count;
        end if;
        return next t.name || ' row ' || i || ' change: ' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next t.name || ' row ' || i || ' change: error ' || sqlstate;
      end;
      -- Delete.
      begin
        perform set_config('request.jwt.claims', p_claims, true);
        execute format('set local role %I', p_role);
        execute format('delete from %s where ctid = $1', t.name) using r.ctid;
        get diagnostics n = row_count;
        return next t.name || ' row ' || i || ' delete: ' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next t.name || ' row ' || i || ' delete: error ' || sqlstate;
      end;
      -- Add: take the row away (as the server), then this person adds it back.
      begin
        execute format('delete from %s where ctid = $1', t.name) using r.ctid;
        perform set_config('request.jwt.claims', p_claims, true);
        execute format('set local role %I', p_role);
        if insert_cols is null then
          n := -1;
        else
          execute format('insert into %1$s (%2$s) select %2$s from jsonb_populate_record(null::%1$s, $1)', t.name, insert_cols) using r.row;
          get diagnostics n = row_count;
        end if;
        return next t.name || ' row ' || i || ' add: ' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next t.name || ' row ' || i || ' add: error ' || sqlstate;
      end;
    end loop;
  end loop;
end
$fn$;`;

/** Everyone's results, as one list of lines. */
async function accessOfEveryone(db, ids) {
  await as(db, null);
  const out = {};
  for (const kind of KINDS) {
    const { role, claims } = claimsOf(ids, kind);
    out[kind] = (await db.query("select x from public.test_access_matrix($1, $2) x", [role, JSON.stringify(claims)])).rows.map((row) => row.x);
  }
  return out;
}

/** Every row of every table in public and storage.objects. */
async function everyRow(db) {
  const tables = (await query(db, "select schemaname || '.' || tablename as t from pg_tables where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects') order by 1")).map((row) => row.t);
  const out = {};
  for (const table of tables) out[table] = (await query(db, `select to_jsonb(t)::text as r from ${table} t order by 1`)).map((row) => row.r);
  return out;
}

const policies = (db) => query(db, `
  select schemaname || '.' || tablename as t, policyname, cmd, roles::text, permissive, qual, with_check
  from pg_policies where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects') order by 1, 2`);

const ROLE_CHECKS = ["is_agency_admin", "is_active_agency_staff", "is_active_agency_customer", "is_active_agency_member", "current_portal_client_id", "uid"];
/** A rule's text with every (select f()) written back as f(). */
const unwrap = (text) => text && text.replace(/\( SELECT ((?:auth\.)?([a-z_]+))\(\) AS \2\)/g, "$1()");
/** A no-argument role check in a rule's text that is not written as (select …). */
const bareCalls = (text) => (text || "").replace(/\( SELECT (?:auth\.)?([a-z_]+)\(\) AS \1\)/g, "")
  .match(new RegExp(`(?<![\\w.])(?:auth\\.)?(?:${ROLE_CHECKS.join("|")})\\(\\)`, "g")) || [];

/** Many kinds of record, so every access rule has rows to let through or refuse. */
async function addData(db, ids) {
  await appSaves(db, { ...ids, customer: ids.owner });
  const add = (person, entity, id, payload) => insertAs(db, person, record(entity, id, payload));
  await add(ids.admin, "Client", "other-client", { company_name: "Other Co" });
  await add(ids.admin, "Project", "p2", { name: "Assigned", client_id: "test-client", assigned_to: [ids.staff], team: [ids.staff] });
  await add(ids.admin, "Task", "t2", { title: "Review", client_id: "test-client", assigned_to: ids.manager, reviewer_id: ids.staff, status: "review" });
  await add(ids.admin, "Task", "t3", { title: "Admin only", client_id: "other-client", assigned_to: ids.admin, status: "todo" });
  await add(ids.admin, "TimeLog", "tl1", { task_id: "t1", user_id: ids.staff, date: "2026-12-22", duration_minutes: 30 });
  await add(ids.admin, "TimeLog", "tl2", { task_id: "t3", user_id: ids.admin, date: "2026-12-22", duration_minutes: 60 });
  await add(ids.admin, "Invoice", "inv9", { invoice_number: "X-1", client_id: "test-client", status: "sent", currency: "INR", items: [] });
  await add(ids.admin, "Expense", "e1", { amount: 100, category: "rent", status: "paid" });
  await add(ids.admin, "IncentiveTarget", "it1", { user_id: ids.staff, amount: 10 });
  await add(ids.admin, "Payslip", "ps1", { user_id: ids.staff, status: "approved", net_pay: 1000 });
  await add(ids.admin, "Payslip", "ps2", { user_id: ids.staff, status: "draft", net_pay: 1000 });
  await add(ids.admin, "Lead", "lead-2", { name: "Staff lead", owner_id: ids.staff, stage: "new" });
  await add(ids.admin, "LeadValue", "lv1", { lead_id: "lead-2", owner_id: ids.staff, amount: 5 });
  await add(ids.admin, "LeadActivity", "la1", { lead_id: "lead-2", by: ids.staff, note: "Called" });
  await add(ids.admin, "SocialPost", "sp1", { client_id: "test-client", title: "Post", assigned_to: ids.staff });
  await add(ids.admin, "MediaAsset", "ma1", { post_id: "sp1", url: "x" });
  await add(ids.admin, "Note", "n1", { text: "A note" });
  await add(ids.admin, "WorkspaceSettings", "ws", { agency_name: "Test agency" });
  await add(ids.admin, "ClientPortalProfile", "cp1", { client_id: "test-client", name: "Portal" });
  await add(ids.admin, "JobRequest", "jr1", { client_id: "test-client", status: "draft", title: "Draft request" });
  await add(ids.admin, "JobRequest", "jr2", { client_id: "test-client", status: "in_progress", title: "Started" });
  await add(ids.admin, "JobRequest", "jr3", { client_id: "other-client", status: "draft", title: "Someone else's" });
  await add(ids.admin, "ClientProfileChangeRequest", "cr1", { client_id: "test-client", status: "pending" });
  await add(ids.admin, "PortalService", "ps-1", { name: "Design" });
  await add(ids.admin, "RequestComment", "rc1", { client_id: "test-client", request_id: "jr2", text: "Hi" });
  await as(db, null);
  await db.query(`insert into storage.buckets (id, name) values ('agency-assets', 'agency-assets'), ('agency-branding', 'agency-branding'),
    ('agency-customer-files', 'agency-customer-files'), ('agency-files', 'agency-files') on conflict do nothing`);
  for (const bucket of ["agency-assets", "agency-branding", "agency-customer-files", "agency-files"]) {
    for (const [kind, folder] of [["staff", ids.staff], ["admin", ids.admin], ["owner", "test-client"], ["owner", "other-client"], ["staff", "t1"]]) {
      await db.query("insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)", [bucket, `${folder}/${kind}-file.png`, ids[kind]]);
    }
  }
  await db.query("insert into storage.objects (bucket_id, name, owner) values ('agency-files', $1, $2)", [`clients/test-client/brief.pdf`, ids.admin]);
}

/** Stops the migration at the n-th change of an access rule, the way a lost connection would. */
const stopAt = (db, count) => db.exec(`
  create sequence public.test_stop_count;
  create function public.test_stop_here() returns event_trigger language plpgsql as $$
  begin
    if nextval('public.test_stop_count') = ${count} then raise exception 'Stopped part way (test)'; end if;
  end $$;
  create event trigger test_stop_here on ddl_command_end when tag in ('ALTER POLICY') execute function public.test_stop_here();`);
const unstop = (db) => db.exec("drop event trigger test_stop_here; drop function public.test_stop_here(); drop sequence public.test_stop_count;");

describe("access rules: the same answers, once per query", () => {
  let db;
  let ids;
  let rulesBefore;
  let rowsBefore;
  let accessBefore;

  beforeAll(async () => {
    db = await databaseBefore();
    ids = await addEveryKind(db);
    await addData(db, ids);
    await as(db, null);
    await db.exec(MATRIX_FUNCTION);
    rulesBefore = await policies(db);
    rowsBefore = await everyRow(db);
    accessBefore = await accessOfEveryone(db, ids);
    await as(db, null);
    await db.exec(sql(SPEED));
  }, SLOW);

  it("every kind of person sees, changes, deletes and adds exactly the same rows in every table", async () => {
    const accessAfter = await accessOfEveryone(db, ids);
    for (const kind of KINDS) expect(accessAfter[kind], kind).toEqual(accessBefore[kind]);
    // The comparison covers every table with access rules, and the rules let some things through and refuse others.
    const tables = new Set(accessBefore.admin.map((line) => line.split(" ")[0]));
    for (const rule of rulesBefore) expect(tables.has(rule.t), rule.t).toBe(true);
    const all = KINDS.flatMap((kind) => accessBefore[kind]);
    for (const op of ["change", "delete", "add"]) {
      expect(all.some((line) => line.endsWith(`${op}: 1`)), `${op} allowed somewhere`).toBe(true);
      expect(all.some((line) => new RegExp(`${op}: (0|error 42501)$`).test(line)), `${op} refused somewhere`).toBe(true);
    }
    // Staff and customers see some rows but not all; the signed-out see nothing in agency_records.
    const records = (kind) => accessBefore[kind].find((line) => line.startsWith("public.agency_records seen:")).split("\n").length;
    expect(records("staff")).toBeGreaterThan(1);
    expect(records("staff")).toBeLessThan(records("admin"));
    expect(records("owner")).toBeLessThan(records("staff"));
    expect(accessBefore.signedOut.find((line) => line.startsWith("public.agency_records seen:"))).toMatch(/seen: (error 42501)?$/);
  }, SLOW);

  it("no row changed", async () => {
    expect(await everyRow(db)).toEqual(rowsBefore);
  }, SLOW);

  it("every rule keeps its name, table, command, roles and logic; only the calls are wrapped", async () => {
    const after = await policies(db);
    expect(after.map(({ qual: _q, with_check: _w, ...rest }) => rest)).toEqual(rulesBefore.map(({ qual: _q, with_check: _w, ...rest }) => rest));
    expect(after).toHaveLength(52);
    for (const [index, rule] of after.entries()) {
      expect(unwrap(rule.qual), rule.policyname).toBe(rulesBefore[index].qual);
      expect(unwrap(rule.with_check), rule.policyname).toBe(rulesBefore[index].with_check);
      expect(bareCalls(rule.qual).concat(bareCalls(rule.with_check)), rule.policyname).toEqual([]);
    }
    // Before, 147 calls ran per row; functions that take a value from the row are left alone.
    expect(rulesBefore.flatMap((rule) => bareCalls(rule.qual).concat(bareCalls(rule.with_check)))).toHaveLength(147);
    const owner = after.find((rule) => rule.policyname === "agency_customer_invitations_owner_read");
    expect(owner.qual).toBe("is_active_portal_client_owner(client_record_id)");
    expect(after.find((rule) => rule.policyname === "agency_assets_member_upload").with_check).toContain("(storage.foldername(name))[1]");
  });

  it("running it again changes nothing", async () => {
    await as(db, null);
    const before = await policies(db);
    await db.exec(sql(SPEED));
    expect(await policies(db)).toEqual(before);
    expect(await everyRow(db)).toEqual(rowsBefore);
  }, SLOW);
});

describe("the speed migration's safety", () => {
  it("stopped part way, it changes nothing", async () => {
    const db = await databaseBefore();
    const before = await policies(db);
    await stopAt(db, 40);
    const result = await attempt(db, sql(SPEED));
    expect(result.error).toMatch(/Stopped part way/);
    await unstop(db);
    expect(await policies(db)).toEqual(before);
    // And it then runs cleanly.
    expect((await attempt(db, sql(SPEED))).error).toBeUndefined();
    expect((await policies(db)).filter((rule) => bareCalls(rule.qual).length || bareCalls(rule.with_check).length)).toEqual([]);
  }, SLOW);

  it("a rule that is not what it expects: stops, names it, and changes nothing", async () => {
    const db = await databaseBefore();
    await as(db, null);
    await db.exec("alter policy notifications_read_own on public.notifications using (recipient_id = auth.uid() or is_agency_admin())");
    const before = await policies(db);
    const result = await attempt(db, sql(SPEED));
    expect(result.error).toMatch(/Nothing was changed\. The access rule notifications_read_own on public\.notifications is not what this migration expects/);
    expect(await policies(db)).toEqual(before);
  }, SLOW);

  it("a rule it does not know, or a changed command or role: stops and changes nothing", async () => {
    const db = await databaseBefore();
    await as(db, null);
    await db.exec("create policy extra_read on public.notifications for select to authenticated using (is_agency_admin())");
    let before = await policies(db);
    let result = await attempt(db, sql(SPEED));
    expect(result.error).toMatch(/Nothing was changed\. These access rules are not in this migration's list: public\.notifications extra_read/);
    expect(await policies(db)).toEqual(before);

    await db.exec("drop policy extra_read on public.notifications; alter policy notifications_read_own on public.notifications to anon, authenticated");
    before = await policies(db);
    result = await attempt(db, sql(SPEED));
    expect(result.error).toMatch(/notifications_read_own on public\.notifications is for SELECT \{anon,authenticated\}, not SELECT \{authenticated\}/);
    expect(await policies(db)).toEqual(before);
  }, SLOW);

  it("waits at most 5 seconds for a lock, and does everything in one statement", () => {
    const text = sql(SPEED);
    expect(text).toMatch(/set_config\('lock_timeout', '5s', true\)/);
    const code = text.replace(/--.*$/gm, "").trim();
    expect(code.startsWith("do $speed$")).toBe(true);
    expect(code.endsWith("$speed$;")).toBe(true);
    // The rules' old and new text are written out in the file, not worked out while it runs.
    expect(text).not.toMatch(/regexp_replace|replace\(/i);
    expect((text.match(/^ {6}\('(public|storage)\./gm) || []).length).toBe(52);
  });
});

describe("speed: 5,000 records", () => {
  const ROWS = 5000;
  const counts = async (db) => {
    await as(db, null);
    await db.exec("select pg_stat_force_next_flush()");
    const rows = (await db.query("select funcname, calls::int from pg_stat_user_functions where funcname = any($1)", [ROLE_CHECKS])).rows;
    await db.exec("select pg_stat_reset()");
    return Object.fromEntries(rows.map((row) => [row.funcname, row.calls]));
  };
  /** Reads 5,000 records as staff, an admin and a customer, then changes them all as an admin. */
  async function measure(db) {
    const ids = await addEveryKind(db);
    await as(db, null);
    await db.query(`insert into public.agency_records (entity, record_id, payload) select 'Note', 'n' || g, '{}' from generate_series(1, ${ROWS}) g`);
    await db.exec("set track_functions = 'all'");
    await counts(db);
    let started = Date.now();
    for (const kind of ["staff", "admin", "owner"]) {
      await as(db, ids[kind]);
      await db.query("select count(*) from public.agency_records where entity = 'Note'");
    }
    const readMs = Date.now() - started;
    const reads = await counts(db);
    started = Date.now();
    await as(db, ids.admin);
    const changed = await db.query("update public.agency_records set payload = payload where entity = 'Note'");
    const changeMs = Date.now() - started;
    return { reads, readMs, change: await counts(db), changeMs, changed: changed.affectedRows };
  }

  it("each role check runs a few times per query, not once per record (and the test can tell)", async () => {
    const before = await measure(await databaseBefore());
    const after = await measure(await (async () => { const db = await databaseBefore(); await db.exec(sql(SPEED)); return db; })());
    // Before: once per record. The test sees it, so it fails if that comes back.
    expect(before.reads.is_agency_admin).toBeGreaterThanOrEqual(ROWS);
    expect(before.change.is_active_agency_staff).toBeGreaterThanOrEqual(ROWS);
    // After, reading: every role check a few times in all.
    for (const name of ROLE_CHECKS) expect(after.reads[name] || 0, name).toBeLessThan(20);
    // After, changing: is_active_agency_staff is called only by the access rules (USING and
    // WITH CHECK). is_agency_admin is also called by row checks (triggers) once per changed
    // row; those are functions, not access rules, and are not changed here.
    expect(after.changed).toBe(ROWS);
    expect(after.change.is_active_agency_staff || 0).toBeLessThan(20);
    console.log(`POLICY SPEED ${ROWS} records. Reading (3 people): before ${before.readMs} ms ${JSON.stringify(before.reads)}; after ${after.readMs} ms ${JSON.stringify(after.reads)}. Changing all as admin: before ${before.changeMs} ms ${JSON.stringify(before.change)}; after ${after.changeMs} ms ${JSON.stringify(after.change)}`);
  }, SLOW);
});
