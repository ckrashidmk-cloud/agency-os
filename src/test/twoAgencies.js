// Two agencies, A and B, next to workspace 1, for the workspace access-rule tests
// (docs/workspaces-plan.md, section 5). Both hold the same record ids, so a rule that
// matches on an id alone would show up at once.
import { as } from "@/test/pgDatabase";

export const WS1 = "00000000-0000-0000-0000-000000000001";
export const WS_A = "00000000-0000-0000-0000-00000000000a";
export const WS_B = "00000000-0000-0000-0000-00000000000b";
export const WORKSPACES = { ws1: WS1, A: WS_A, B: WS_B };

/**
 * Who belongs where, with which role. A customer entry is [role, client, owner].
 * freelancer: staff in A, admin in B. bothCustomer: a customer of client c-1 in A and of
 * c-2 in B (and B also has a c-1, of someone else). ownerAdmin: platform owner and A's
 * admin. platformOwner and nobody: no membership anywhere (only the pending one every
 * sign-up gets in workspace 1).
 */
export const MEMBERS = {
  aAdmin: { A: ["admin"] },
  aStaff: { A: ["user"] },
  aStaff2: { A: ["user"] },
  aCustomer: { A: ["customer", "c-1", true] },
  bAdmin: { B: ["admin"] },
  bStaff: { B: ["user"] },
  bCustomer: { B: ["customer", "c-1", true] },
  freelancer: { A: ["user"], B: ["admin"] },
  bothCustomer: { A: ["customer", "c-1", false], B: ["customer", "c-2", true] },
  ownerAdmin: { A: ["admin"] },
  platformOwner: {},
  nobody: {},
};
export const PLATFORM_OWNERS = ["platformOwner", "ownerAdmin"];
export const PEOPLE_KEYS = Object.keys(MEMBERS);

/** The records of one workspace, pointing at that workspace's own people. */
export const recordsFor = (p) => [
  ["Client", "c-1", { company_name: "Client one" }],
  ["Client", "c-2", { company_name: "Client two" }],
  ["Project", "p1", { name: "Project", client_id: "c-1" }],
  ["Task", "t1", { title: "Staff task", client_id: "c-1", project_id: "p1", assigned_to: p.staff, status: "todo" }],
  ["Task", "t2", { title: "Admin task", client_id: "c-2", assigned_to: p.admin, status: "todo" }],
  ["TimeLog", "tl1", { task_id: "t1", user_id: p.staff, date: "2026-12-22", duration_minutes: 30 }],
  ["Invoice", "inv1", { invoice_number: "INV/2026-27/001", client_id: "c-1", status: "sent", currency: "INR", items: [] }],
  ["Expense", "e1", { amount: 100, category: "rent" }],
  ["Payslip", "ps1", { user_id: p.staff, status: "approved", net_pay: 1000 }],
  ["IncentiveTarget", "it1", { user_id: p.staff, amount: 10 }],
  ["Lead", "l1", { name: "Lead", owner_id: p.staff, stage: "new" }],
  ["LeadValue", "lv1", { lead_id: "l1", owner_id: p.staff, amount: 5 }],
  ["LeadActivity", "la1", { lead_id: "l1", by: p.staff, note: "Called" }],
  ["User", "u-staff", { role: "user", full_name: "Staff" }],
  ["Note", "n1", { text: "A note" }],
  ["SocialPost", "sp1", { client_id: "c-1", title: "Post", assigned_to: p.staff }],
  ["MediaAsset", "ma1", { post_id: "sp1", url: "x" }],
  ["WorkspaceSettings", "wss", { workspace_name: "Settings" }],
  ["ClientPortalProfile", "cpp1", { client_id: "c-1", name: "Portal one" }],
  ["ClientPortalProfile", "cpp2", { client_id: "c-2", name: "Portal two" }],
  ["JobRequest", "jr1", { client_id: "c-1", status: "draft", title: "Request one" }],
  ["JobRequest", "jr2", { client_id: "c-2", status: "draft", title: "Request two" }],
  ["ClientProfileChangeRequest", "cr1", { client_id: "c-1", status: "pending" }],
  ["PortalService", "svc1", { name: "Design" }],
  ["RequestComment", "rc1", { client_id: "c-2", request_id: "jr2", text: "Hi" }],
];

/** Tables that are not in any workspace, with the reason (plan 5.2). */
export const NO_WORKSPACE_TABLES = {
  agency_profiles: "a person's identity; admins read people of their own workspaces",
  user_account_profiles: "a person's identity; admins read people of their own workspaces",
  auth_security_settings: "project-wide sign-in settings (split later); workspace 1's admins only",
  backup_runs: "the whole-database backup's history (workspace_id is a text label); workspace 1's admins only",
  workspaces: "the workspace itself; members read id, name and slug of their own",
  platform_owners: "platform level; no browser access",
  platform_audit: "platform level; no browser access",
  stripe_webhook_events: "Stripe event ids are global; no browser access",
};

/**
 * Makes workspaces A and B, the people and their memberships, and the same data in
 * workspace 1, A and B. Returns { ids, people: { A: {...}, B: {...} } }.
 * The old unique keys of step 5 are dropped after the sign-ups: they go before a second
 * agency is approved, and while they exist a record id can be in one workspace only.
 * Functions that still use them (plan 7.5) then fail, which the tests read as "refused".
 */
export async function addTwoAgencies(db) {
  await as(db, null);
  await db.query(`insert into public.workspaces (id, name, slug, status) values ($1, 'Agency A', 'agency-a', 'active'), ($2, 'Agency B', 'agency-b', 'active')`, [WS_A, WS_B]);
  const ids = {};
  for (const key of PEOPLE_KEYS) {
    const { rows } = await db.query("insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2, now()) returning id", [`${key.toLowerCase()}@example.test`, { full_name: key }]);
    ids[key] = rows[0].id;
  }
  for (const [key, where] of Object.entries(MEMBERS)) {
    for (const [ws, [role, client = null, owner = false]] of Object.entries(where)) {
      await db.query("insert into public.workspace_members (workspace_id, user_id, role, status, client_record_id, customer_owner) values ($1, $2, $3, 'active', $4, $5)",
        [WORKSPACES[ws], ids[key], role, client, owner]);
    }
  }
  for (const key of PLATFORM_OWNERS) await db.query("insert into public.platform_owners (user_id) values ($1)", [ids[key]]);
  const people = {
    ws1: { admin: ids.aAdmin, staff: ids.aStaff, customer: ids.aCustomer },
    A: { admin: ids.aAdmin, staff: ids.aStaff, customer: ids.aCustomer },
    B: { admin: ids.bAdmin, staff: ids.bStaff, customer: ids.bCustomer },
  };
  // Sign-up (above) still uses the old keys, so they go only now.
  const keys = (await db.query("select conrelid::regclass::text as t, conname from pg_constraint where connamespace = 'public'::regnamespace and conname like '%\\_old\\_key'")).rows;
  for (const { t, conname } of keys) await db.exec(`alter table ${t} drop constraint ${conname}`);
  // The data, as the server, without row checks (they still think of workspace 1 only).
  await db.exec("set session_replication_role = replica");
  for (const [label, ws] of Object.entries(WORKSPACES)) {
    const p = people[label];
    for (const [entity, id, payload] of recordsFor(p)) {
      await db.query("insert into public.agency_records (workspace_id, entity, record_id, payload) values ($1, $2, $3, $4) on conflict do nothing", [ws, entity, id, { id, ...payload }]);
    }
    const code = (label === "ws1" ? "1" : label === "A" ? "a" : "b").repeat(64);
    const others = [
      ["insert into public.staff_invitations (workspace_id, email, role, invited_by, expires_at) values ($1, 'invited@example.test', 'user', $2, now() + interval '1 day')", [ws, p.admin]],
      ["insert into public.agency_customer_invitations (workspace_id, email, client_record_id, invited_by, expires_at) values ($1, 'buyer@example.test', 'c-1', $2, now() + interval '1 day')", [ws, p.admin]],
      ["insert into public.agency_email_settings (workspace_id, id) values ($1, true) on conflict do nothing", [ws]],
      ["insert into public.agency_private_settings (workspace_id, id, bank_india) values ($1, true, '{\"bank_name\":\"Bank\"}') on conflict do nothing", [ws]],
      ["insert into public.agency_remote_work_settings (workspace_id, id) values ($1, true) on conflict do nothing", [ws]],
      ["insert into public.agency_remote_work_profiles (workspace_id, staff_id) values ($1, $2) on conflict do nothing", [ws, p.staff]],
      ["insert into public.agency_staff_availability (workspace_id, staff_id) values ($1, $2) on conflict do nothing", [ws, p.staff]],
      ["insert into public.agency_number_sequences (workspace_id, kind, year, last_value) values ($1, 'invoice', 2026, 1) on conflict do nothing", [ws]],
      ["insert into public.auth_security_audit (workspace_id, actor_id, action, target_user_id) values ($1, $2, 'test_action', $3)", [ws, p.admin, p.staff]],
      ["insert into public.agency_email_activity (workspace_id, recipient, email_type, status) values ($1, 'invited@example.test', 'test', 'accepted')", [ws]],
      ["insert into public.client_request_links (workspace_id, client_id, code) values ($1, 'c-1', $2) on conflict do nothing", [ws, code]],
      ["insert into public.request_link_sessions (workspace_id, client_id, job_id) values ($1, 'c-1', 'jr1')", [ws]],
      ["insert into public.notification_settings (workspace_id, user_id) values ($1, $2) on conflict do nothing", [ws, p.staff]],
      ["insert into public.task_stage_events (workspace_id, task_id, actor_id, actor_role, to_status) values ($1, 't1', $2, 'user', 'todo')", [ws, p.staff]],
      ["insert into public.task_assignment_history (workspace_id, task_id, user_id) values ($1, 't1', $2) on conflict do nothing", [ws, p.staff]],
    ];
    for (const person of [p.staff, p.customer, ids.freelancer, ids.bothCustomer]) {
      others.push(["insert into public.notifications (workspace_id, recipient_id, kind, record_entity, record_id, title) values ($1, $2, 'task_assigned', 'Task', 't1', 'Note')", [ws, person]]);
    }
    for (const [text, params] of others) await db.query(text, params);
  }
  await db.query("insert into public.backup_runs (kind, started_by) values ('records', $1)", [ids.aAdmin]);
  await db.exec("set session_replication_role = origin");
  return { ids, people };
}

/** A signed-in person's token claims; platform owners sign in with two-step login. */
export const claimsFor = (ids, key, { aal } = {}) => ({
  sub: ids[key], role: "authenticated", aal: aal || (PLATFORM_OWNERS.includes(key) ? "aal2" : "aal1"), app_metadata: { provider: "email" },
});

/**
 * A test-only function: for one person, every row of every table in public with access
 * rules, and for each row whether they see it, may change it, delete it, add it back, add
 * it into each other workspace, and move it to each other workspace. Each try is undone.
 * One line per row and try: "table|workspace|key|try|result" (result: 1 = done, 0 = no
 * row, -1 = no right to try, or "error <code>").
 */
export const WORKSPACE_MATRIX = `
create or replace function public.test_workspace_matrix(p_claims text, p_workspaces uuid[]) returns setof text
language plpgsql as $fn$
declare
  t record;
  r record;
  update_col text;
  insert_cols text;
  n integer;
  ws_of text;
  row_key text;
  other uuid;
  has_ws boolean;
  prefix text;
begin
  for t in
    select format('%I.%I', s.nspname, c.relname) as name, c.oid, c.relname
    from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where c.relkind = 'r' and c.relrowsecurity and s.nspname = 'public' and c.relname not like 'test_%'
    order by 1
  loop
    select (array_agg(format('%I', a.attname) order by a.attnum) filter (where has_column_privilege('authenticated', t.oid, a.attname, 'UPDATE') and a.attname <> 'workspace_id'))[1],
           string_agg(format('%I', a.attname), ', ' order by a.attnum) filter (where has_column_privilege('authenticated', t.oid, a.attname, 'INSERT'))
      into update_col, insert_cols
    from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '';
    select exists (select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = 'workspace_id' and a.atttypid = 'uuid'::regtype) into has_ws;

    for r in execute format('select ctid, to_jsonb(x) as row from %s x order by to_jsonb(x)::text', t.name) loop
      ws_of := case when has_ws then r.row ->> 'workspace_id' when t.relname = 'workspaces' then r.row ->> 'id' else '-' end;
      row_key := coalesce((r.row ->> 'entity') || '/' || (r.row ->> 'record_id'), r.row ->> 'email', r.row ->> 'staff_id', r.row ->> 'user_id',
        r.row ->> 'client_id', r.row ->> 'task_id', r.row ->> 'kind', r.row ->> 'slug', r.row ->> 'id', left(md5(r.row::text), 8));
      if t.relname = 'notifications' then row_key := r.row ->> 'recipient_id'; end if;
      prefix := t.relname || '|' || ws_of || '|' || row_key || '|';

      begin
        perform set_config('request.jwt.claims', p_claims, true);
        set local role authenticated;
        execute format('select count(*) from %s where ctid = $1', t.name) using r.ctid into n;
        return next prefix || 'seen|' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next prefix || 'seen|error ' || sqlstate;
      end;

      begin
        perform set_config('request.jwt.claims', p_claims, true);
        set local role authenticated;
        if update_col is null then n := -1;
        else
          execute format('update %s set %s = %s where ctid = $1', t.name, update_col, update_col) using r.ctid;
          get diagnostics n = row_count;
        end if;
        return next prefix || 'change|' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next prefix || 'change|error ' || sqlstate;
      end;

      begin
        perform set_config('request.jwt.claims', p_claims, true);
        set local role authenticated;
        execute format('delete from %s where ctid = $1', t.name) using r.ctid;
        get diagnostics n = row_count;
        return next prefix || 'delete|' || n;
        raise exception 'undo' using errcode = 'TST01';
      exception
        when sqlstate 'TST01' then null;
        when others then return next prefix || 'delete|error ' || sqlstate;
      end;

      foreach other in array (case when has_ws then p_workspaces else array[null::uuid] end) loop
        -- Add: the server takes the row away, then this person adds it back (into its own
        -- workspace, or into another one).
        begin
          execute format('delete from %s where ctid = $1', t.name) using r.ctid;
          perform set_config('request.jwt.claims', p_claims, true);
          set local role authenticated;
          if insert_cols is null then n := -1;
          else
            execute format('insert into %1$s (%2$s) select %2$s from jsonb_populate_record(null::%1$s, $1)', t.name, insert_cols)
              using (case when other is null then r.row else r.row || jsonb_build_object('workspace_id', other) end);
            get diagnostics n = row_count;
          end if;
          return next prefix || case when other is null or other::text = ws_of then 'add' else 'add to ' || other end || '|' || n;
          raise exception 'undo' using errcode = 'TST01';
        exception
          when sqlstate 'TST01' then null;
          when others then return next prefix || case when other is null or other::text = ws_of then 'add' else 'add to ' || other end || '|error ' || sqlstate;
        end;
        continue when other is null or other::text = ws_of;
        -- Move: change the row's workspace.
        begin
          perform set_config('request.jwt.claims', p_claims, true);
          set local role authenticated;
          execute format('update %s set workspace_id = $2 where ctid = $1', t.name) using r.ctid, other;
          get diagnostics n = row_count;
          return next prefix || 'move to ' || other || '|' || n;
          raise exception 'undo' using errcode = 'TST01';
        exception
          when sqlstate 'TST01' then null;
          when others then return next prefix || 'move to ' || other || '|error ' || sqlstate;
        end;
      end loop;
    end loop;
  end loop;
end
$fn$;`;

/** The step 3 lock switched off: the guard keeps only "a saved row never moves". For tests, inside a transaction. */
export const LOCK_OFF = `
create or replace function public.workspace_row_guard() returns trigger language plpgsql set search_path = public as $g$
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'A saved row cannot be moved to another workspace (%).', tg_table_name using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $g$;`;

/** Parsed matrix lines. */
export const parseMatrix = (lines) => lines.map((line) => {
  const [table, ws, key, op, result] = line.split("|");
  return { table, ws, key, op, result, line };
});
export const done = (entry) => entry.result === "1";
