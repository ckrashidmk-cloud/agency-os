-- Workspaces, step 5 of docs/workspaces-plan.md: primary keys per workspace.
-- Requires 20270122000000_workspace_columns.sql (workspace_id on these tables).
--
-- New primary keys (workspace_id first):
--   agency_records               (workspace_id, entity, record_id)
--   agency_email_settings        (workspace_id)
--   agency_private_settings      (workspace_id)
--   agency_remote_work_settings  (workspace_id)
--   agency_number_sequences      (workspace_id, kind, year)
--   agency_staff_availability    (workspace_id, staff_id)
--   agency_remote_work_profiles  (workspace_id, staff_id)
--   notification_settings        (workspace_id, user_id)
--   client_request_links         (workspace_id, client_id)
--   task_assignment_history      (workspace_id, task_id, user_id)
-- The other tables with workspace_id keep their uuid (or identity) keys, which are unique
-- everywhere.
--
-- The old key of each table stays, as the unique rule <table>_old_key, so that every
-- "on conflict (entity, record_id)", "(kind, year)", "(staff_id)", "(user_id)",
-- "(client_id)" and "(id)" in database functions, the app, Edge Functions, scripts and
-- pages already open keeps working unchanged. The list of those places, and the step that
-- moves each one, is in docs/workspaces-plan.md, 7.5. The old rules are dropped only when
-- that list is empty, and before a second agency is approved: while they exist, a record
-- id, number counter, person or link can be in one workspace only.
--
-- Also unchanged: the single-row settings tables keep "check (id)" with id always true,
-- so with id's unique rule they still hold one row in all. No foreign key points at any
-- of these keys. No row is changed.
--
-- The backup pages through these tables by workspace first (backup_tables). Backups made
-- before this step name the old keys; the restore uses the key a backup names, and the
-- old unique rules make it work.
--
-- Safety: lock_timeout 5s (stops cleanly when the live app is busy); all key changes are
-- one statement (done completely or not at all); safe to run twice (a table whose primary
-- key is already the new one is skipped).

do $step5$
declare
  item record;
  current_key text[];
  old_key text;
  missing text;
begin
  perform set_config('lock_timeout', '5s', true);

  select string_agg(t, ', ') into missing
  from unnest(array['agency_records', 'agency_email_settings', 'agency_private_settings', 'agency_remote_work_settings',
                    'agency_number_sequences', 'agency_staff_availability', 'agency_remote_work_profiles',
                    'notification_settings', 'client_request_links', 'task_assignment_history']) t
  where not exists (
    select 1 from pg_attribute a
    where a.attrelid = to_regclass('public.' || t) and a.attname = 'workspace_id' and not a.attisdropped);
  if missing is not null then
    raise exception 'Nothing was changed. These tables have no workspace_id yet: %. Run 20270122000000_workspace_columns.sql first.', missing;
  end if;

  for item in
    select * from (values
      ('agency_records', array['entity', 'record_id'], array['workspace_id', 'entity', 'record_id']),
      ('agency_email_settings', array['id'], array['workspace_id']),
      ('agency_private_settings', array['id'], array['workspace_id']),
      ('agency_remote_work_settings', array['id'], array['workspace_id']),
      ('agency_number_sequences', array['kind', 'year'], array['workspace_id', 'kind', 'year']),
      ('agency_staff_availability', array['staff_id'], array['workspace_id', 'staff_id']),
      ('agency_remote_work_profiles', array['staff_id'], array['workspace_id', 'staff_id']),
      ('notification_settings', array['user_id'], array['workspace_id', 'user_id']),
      ('client_request_links', array['client_id'], array['workspace_id', 'client_id']),
      ('task_assignment_history', array['task_id', 'user_id'], array['workspace_id', 'task_id', 'user_id'])
    ) as keys(table_name, old_columns, new_columns)
  loop
    select array_agg(a.attname::text order by k.n), max(c.conname) into current_key, old_key
    from pg_constraint c
    cross join lateral unnest(c.conkey) with ordinality as k(attnum, n)
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
    where c.conrelid = format('public.%I', item.table_name)::regclass and c.contype = 'p';

    continue when current_key = item.new_columns;
    if current_key is distinct from item.old_columns then
      raise exception 'Nothing was changed. The primary key of % is (%), not (%) as expected.',
        item.table_name, array_to_string(current_key, ', '), array_to_string(item.old_columns, ', ');
    end if;

    -- The old key, as a unique rule, before the primary key moves.
    if not exists (select 1 from pg_constraint where conrelid = format('public.%I', item.table_name)::regclass and conname = item.table_name || '_old_key') then
      execute format('alter table public.%I add constraint %I unique (%s)',
        item.table_name, item.table_name || '_old_key',
        (select string_agg(format('%I', col), ', ') from unnest(item.old_columns) col));
    end if;
    execute format('alter table public.%I drop constraint %I', item.table_name, old_key);
    execute format('alter table public.%I add constraint %I primary key (%s)',
      item.table_name, item.table_name || '_pkey',
      (select string_agg(format('%I', col), ', ') from unnest(item.new_columns) col));
  end loop;
end
$step5$;

-- The backup's lists, as in 20270121000000_workspaces.sql, paging the tables above by
-- workspace first. Every sort key is still unique (the old keys are unique rules).
create or replace function public.backup_tables()
returns table (table_name text, sort_key text)
language sql
immutable
set search_path = public
as $$
  values
    ('agency_profiles', 'id::text'),
    ('user_account_profiles', 'user_id::text'),
    ('agency_records', 'workspace_id::text || chr(31) || entity || chr(31) || record_id'),
    ('agency_number_sequences', 'workspace_id::text || chr(31) || kind || chr(31) || lpad(year::text, 6, ''0'')'),
    ('agency_private_settings', 'workspace_id::text'),
    ('agency_email_settings', 'workspace_id::text'),
    ('auth_security_settings', 'id::text'),
    ('auth_security_audit', 'id::text'),
    ('agency_email_activity', 'id::text'),
    ('agency_remote_work_settings', 'workspace_id::text'),
    ('agency_remote_work_profiles', 'workspace_id::text || chr(31) || staff_id::text'),
    ('agency_staff_availability', 'workspace_id::text || chr(31) || staff_id::text'),
    ('notification_settings', 'workspace_id::text || chr(31) || user_id::text'),
    ('notifications', 'id::text'),
    ('task_stage_events', 'lpad(id::text, 20, ''0'')'),
    ('task_assignment_history', 'workspace_id::text || chr(31) || task_id || chr(31) || user_id::text'),
    ('stripe_webhook_events', 'id'),
    ('workspaces', 'id::text'),
    ('workspace_members', 'workspace_id::text || chr(31) || user_id::text')
$$;

revoke all on function public.backup_tables() from public, anon, authenticated;
grant execute on function public.backup_tables() to service_role;
