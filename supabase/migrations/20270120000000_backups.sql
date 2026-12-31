-- Backups: admins download every business record, and a list of every stored file.
--
--   * backup_runs: one row per backup, made by backup_start and closed by backup_finish:
--     who started it, when, which kind (records or files), whether it finished, and its
--     counts and money totals. Admins read it (the "last backup" date); nobody writes
--     to it directly.
--   * The tables a backup reads are listed here, in the database, not in the page:
--     backup_tables(). Left out on purpose (backup_left_out()): invitations, request link
--     codes and their sessions, and the backup history itself. Logins and passwords are
--     in auth.users, which a backup never reads. backup_start refuses to run when the
--     public schema has a table in neither list, so a table added later can never be
--     missed without anyone noticing.
--   * Every function checks in the database that the caller is an active admin
--     (is_agency_admin()); the page's own check is only for display.
--   * Records are read in pages of up to 2,000 rows, in key order, so there is no limit
--     on how many a backup holds. The page compares the row counts at the start and the
--     end with what it read, and refuses to give a backup when they differ.
--   * workspace: today there is one agency, "default". backup_start takes the workspace
--     and refuses any other, so a later per-agency backup changes only this check.
--   * Unchanged: every existing table, policy and trigger.
--
-- Requires 20261016000000_auth_controls_and_verified_access.sql (is_agency_admin).

-- ---------------------------------------------------------------------------
-- 1. The backup history
-- ---------------------------------------------------------------------------

create table if not exists public.backup_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null default 'default',
  kind text not null check (kind in ('records', 'files')),
  status text not null default 'started' check (status in ('started', 'complete', 'failed')),
  -- No foreign key: the history stays when a person is removed.
  started_by uuid not null,
  started_by_email text not null default '',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb not null default '{}'::jsonb,
  error text not null default ''
);

create index if not exists backup_runs_latest on public.backup_runs (kind, status, finished_at desc);

alter table public.backup_runs enable row level security;

drop policy if exists backup_runs_admin_read on public.backup_runs;
create policy backup_runs_admin_read
  on public.backup_runs for select to authenticated
  using (public.is_agency_admin());

revoke all on public.backup_runs from public, anon, authenticated;
grant select on public.backup_runs to authenticated;
grant all on public.backup_runs to service_role;

-- ---------------------------------------------------------------------------
-- 2. What a backup reads, and what it leaves out
-- ---------------------------------------------------------------------------

-- The tables a backup reads, with the key it pages by (unique, sorted as "C" text).
create or replace function public.backup_tables()
returns table (table_name text, sort_key text)
language sql
immutable
set search_path = public
as $$
  values
    ('agency_profiles', 'id::text'),
    ('user_account_profiles', 'user_id::text'),
    ('agency_records', 'entity || chr(31) || record_id'),
    ('agency_number_sequences', 'kind || chr(31) || lpad(year::text, 6, ''0'')'),
    ('agency_private_settings', 'id::text'),
    ('agency_email_settings', 'id::text'),
    ('auth_security_settings', 'id::text'),
    ('auth_security_audit', 'id::text'),
    ('agency_email_activity', 'id::text'),
    ('agency_remote_work_settings', 'id::text'),
    ('agency_remote_work_profiles', 'staff_id::text'),
    ('agency_staff_availability', 'staff_id::text'),
    ('notification_settings', 'user_id::text'),
    ('notifications', 'id::text'),
    ('task_stage_events', 'lpad(id::text, 20, ''0'')'),
    ('task_assignment_history', 'task_id || chr(31) || user_id::text'),
    ('stripe_webhook_events', 'id')
$$;

-- Tables in public a backup never reads, and why.
create or replace function public.backup_left_out()
returns table (table_name text, reason text)
language sql
immutable
set search_path = public
as $$
  values
    ('staff_invitations', 'Invitations: sign-in links, not business records. Invite people again after a restore.'),
    ('agency_customer_invitations', 'Invitations: sign-in links, not business records. Invite people again after a restore.'),
    ('client_request_links', 'Request link codes are secret. Make new links after a restore.'),
    ('request_link_sessions', 'Request link sessions are short-lived sign-ins.'),
    ('backup_runs', 'The backup history itself. A restore leaves it as it is.')
$$;

revoke all on function public.backup_tables() from public, anon, authenticated;
grant execute on function public.backup_tables() to service_role;
revoke all on function public.backup_left_out() from public, anon, authenticated;
grant execute on function public.backup_left_out() to service_role;

-- ---------------------------------------------------------------------------
-- 3. Counts, and the admin check every function shares
-- ---------------------------------------------------------------------------

create or replace function public.backup_require_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_agency_admin() then
    raise exception 'Only an active admin can make a backup.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.backup_require_admin() from public, anon, authenticated;
grant execute on function public.backup_require_admin() to service_role;

-- Rows in each backed-up table, and the stored files: { tables: {name: n}, files: {count, bytes} }.
create or replace function public.backup_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  item record;
  counted bigint;
  tables jsonb := '{}'::jsonb;
  file_count bigint;
  file_bytes numeric;
begin
  perform public.backup_require_admin();
  for item in select * from public.backup_tables() loop
    execute format('select count(*) from public.%I', item.table_name) into counted;
    tables := tables || jsonb_build_object(item.table_name, counted);
  end loop;
  select count(*), coalesce(sum(coalesce((metadata ->> 'size')::numeric, 0)), 0)
    into file_count, file_bytes from storage.objects;
  return jsonb_build_object('tables', tables, 'files', jsonb_build_object('count', file_count, 'bytes', file_bytes));
end;
$$;

revoke all on function public.backup_counts() from public, anon;
grant execute on function public.backup_counts() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Start, read, finish
-- ---------------------------------------------------------------------------

-- Starts a backup and records who started it. Returns the run id, every table with its
-- key and columns and row count, what is left out, and the file count.
create or replace function public.backup_start(p_kind text, p_workspace text default 'default')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  uncovered text;
  run_id uuid;
  run_started timestamptz;
  email text;
  counts jsonb;
  tables jsonb;
begin
  perform public.backup_require_admin();
  if p_kind is null or p_kind not in ('records', 'files') then
    raise exception 'A backup is of records or of files.' using errcode = '22023';
  end if;
  if coalesce(p_workspace, '') <> 'default' then
    raise exception 'Only the whole agency (workspace "default") can be backed up yet.' using errcode = '22023';
  end if;

  select string_agg(t.tablename, ', ' order by t.tablename) into uncovered
  from pg_tables t
  where t.schemaname = 'public'
    and t.tablename not in (select table_name from public.backup_tables())
    and t.tablename not in (select table_name from public.backup_left_out());
  if uncovered is not null then
    raise exception 'The backup does not know these tables yet: %. Nothing was backed up.', uncovered
      using hint = 'Add each one to backup_tables() or backup_left_out() in a migration.';
  end if;

  select coalesce(p.email, '') into email from public.agency_profiles p where p.id = auth.uid();
  insert into public.backup_runs (workspace_id, kind, started_by, started_by_email)
  values (p_workspace, p_kind, auth.uid(), coalesce(email, ''))
  returning id, started_at into run_id, run_started;

  counts := public.backup_counts();

  select jsonb_agg(jsonb_build_object(
      'name', b.table_name,
      'count', (counts -> 'tables' ->> b.table_name)::bigint,
      'key_columns', (
        select jsonb_agg(a.attname::text order by k.n)
        from pg_index i
        cross join lateral unnest(i.indkey) with ordinality as k(attnum, n)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where i.indrelid = format('public.%I', b.table_name)::regclass and i.indisprimary),
      'columns', (
        select jsonb_agg(a.attname::text order by a.attnum)
        from pg_attribute a
        where a.attrelid = format('public.%I', b.table_name)::regclass and a.attnum > 0 and not a.attisdropped)
    ) order by b.table_name)
    into tables
  from public.backup_tables() b;

  return jsonb_build_object(
    'run_id', run_id,
    'started_at', run_started,
    'workspace_id', p_workspace,
    'tables', tables,
    'left_out', (select jsonb_agg(jsonb_build_object('name', l.table_name, 'reason', l.reason) order by l.table_name) from public.backup_left_out() l),
    'files', counts -> 'files'
  );
end;
$$;

revoke all on function public.backup_start(text, text) from public, anon;
grant execute on function public.backup_start(text, text) to authenticated, service_role;

-- One page of a backed-up table: { rows: [...], next: key or null }. Pass `next` back as
-- p_after for the following page; null means the table is finished.
create or replace function public.backup_page(p_table text, p_after text default null, p_limit integer default 1000)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  key_sql text;
  page_size integer := least(greatest(coalesce(p_limit, 1000), 1), 2000);
  page jsonb;
  last_key text;
  found integer;
begin
  perform public.backup_require_admin();
  select b.sort_key into key_sql from public.backup_tables() b where b.table_name = p_table;
  if key_sql is null then
    raise exception 'A backup does not read the table "%".', p_table using errcode = '42501';
  end if;
  execute format(
    'select coalesce(jsonb_agg(r.row_data order by r.k), ''[]''::jsonb), max(r.k), count(*)
     from (select to_jsonb(t) as row_data, (%1$s) collate "C" as k
           from public.%2$I t
           where $1 is null or (%1$s) collate "C" > $1 collate "C"
           order by 2 limit $2) r',
    key_sql, p_table)
    into page, last_key, found
    using p_after, page_size;
  return jsonb_build_object('rows', page, 'next', case when found = page_size then last_key end);
end;
$$;

revoke all on function public.backup_page(text, text, integer) from public, anon;
grant execute on function public.backup_page(text, text, integer) to authenticated, service_role;

-- One page of the stored-file list (every bucket): { rows: [...], next }.
create or replace function public.backup_file_page(p_after text default null, p_limit integer default 1000)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  page_size integer := least(greatest(coalesce(p_limit, 1000), 1), 2000);
  page jsonb;
  last_key text;
  found integer;
begin
  perform public.backup_require_admin();
  select coalesce(jsonb_agg(r.row_data order by r.k), '[]'::jsonb), max(r.k), count(*)
    into page, last_key, found
  from (
    select jsonb_build_object(
        'bucket', o.bucket_id,
        'name', o.name,
        'size', coalesce((o.metadata ->> 'size')::bigint, 0),
        'type', coalesce(o.metadata ->> 'mimetype', ''),
        'created_at', o.created_at,
        'updated_at', o.updated_at) as row_data,
      (o.bucket_id || chr(31) || o.name) collate "C" as k
    from storage.objects o
    where p_after is null or (o.bucket_id || chr(31) || o.name) collate "C" > p_after collate "C"
    order by 2
    limit page_size
  ) r;
  return jsonb_build_object('rows', page, 'next', case when found = page_size then last_key end);
end;
$$;

revoke all on function public.backup_file_page(text, integer) from public, anon;
grant execute on function public.backup_file_page(text, integer) to authenticated, service_role;

-- Closes a backup the caller started: complete (with its summary) or failed (with why).
create or replace function public.backup_finish(p_run uuid, p_complete boolean, p_summary jsonb default '{}'::jsonb, p_error text default '')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  closed public.backup_runs;
begin
  perform public.backup_require_admin();
  update public.backup_runs
     set status = case when p_complete then 'complete' else 'failed' end,
         finished_at = now(),
         summary = coalesce(p_summary, '{}'::jsonb),
         error = left(coalesce(p_error, ''), 2000)
   where id = p_run and started_by = auth.uid() and status = 'started'
  returning * into closed;
  if closed.id is null then
    raise exception 'This backup was not started by you, or it is already finished.' using errcode = '42501';
  end if;
  return to_jsonb(closed);
end;
$$;

revoke all on function public.backup_finish(uuid, boolean, jsonb, text) from public, anon;
grant execute on function public.backup_finish(uuid, boolean, jsonb, text) to authenticated, service_role;
