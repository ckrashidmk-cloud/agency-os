// What each kind of person can see, change, delete and add, table by table, for the
// workspaces migration tests: run it on one database before and after a migration, and
// the results must match. Also the workspace 1 data it runs on.
import { as } from "@/test/pgDatabase";
import { appSaves, insertAs, record } from "@/test/workspaceScenario";

export const query = async (db, text, params = []) => {
  await as(db, null);
  return (await db.query(text, params)).rows;
};

// The kinds of person asked for, plus two more the role checks tell apart.
export const KINDS = ["admin", "manager", "staff", "owner", "second", "pending", "inactive", "unverified", "signedOut", "google", "noProfile"];

export const claimsOf = (ids, kind) => (kind === "signedOut"
  ? { role: "anon", claims: { role: "anon" } }
  : { role: "authenticated", claims: { sub: ids[kind], role: "authenticated", app_metadata: { provider: kind === "google" ? "google" : "email" } } });

/** A test-only function: what one person can see, change, delete and add, table by table. */
export const MATRIX_FUNCTION = `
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
export async function accessOfEveryone(db, ids) {
  await as(db, null);
  const out = {};
  for (const kind of KINDS) {
    const { role, claims } = claimsOf(ids, kind);
    out[kind] = (await db.query("select x from public.test_access_matrix($1, $2) x", [role, JSON.stringify(claims)])).rows.map((row) => row.x);
  }
  return out;
}

/** Every row of every table in public and storage.objects. */
export async function everyRow(db) {
  const tables = (await query(db, "select schemaname || '.' || tablename as t from pg_tables where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects') order by 1")).map((row) => row.t);
  const out = {};
  for (const table of tables) out[table] = (await query(db, `select to_jsonb(t)::text as r from ${table} t order by 1`)).map((row) => row.r);
  return out;
}

export const policies = (db) => query(db, `
  select schemaname || '.' || tablename as t, policyname, cmd, roles::text, permissive, qual, with_check
  from pg_policies where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects') order by 1, 2`);

export const ROLE_CHECKS = ["is_agency_admin", "is_active_agency_staff", "is_active_agency_customer", "is_active_agency_member", "current_portal_client_id", "uid"];
/** A rule's text with every (select f()) written back as f(). */
export const unwrap = (text) => text && text.replace(/\( SELECT ((?:auth\.)?([a-z_]+))\(\) AS \2\)/g, "$1()");
/** A no-argument role check in a rule's text that is not written as (select …). */
export const bareCalls = (text) => (text || "").replace(/\( SELECT (?:auth\.)?([a-z_]+)\(\) AS \1\)/g, "")
  .match(new RegExp(`(?<![\\w.])(?:auth\\.)?(?:${ROLE_CHECKS.join("|")})\\(\\)`, "g")) || [];

/** Many kinds of record, so every access rule has rows to let through or refuse. */
export async function addData(db, ids) {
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

