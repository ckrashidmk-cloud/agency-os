-- Workspaces, step 0b of docs/workspaces-plan.md (4.1): the rights signed-in people (role
-- authenticated) and signed-out visitors (role anon) have on the tables in public are
-- exactly what the migrations grant, and nothing more.
--
-- Why: the live project gives anon and authenticated automatic rights on new tables, and
-- the test project does not. So live holds rights no migration granted, on
-- agency_profiles, agency_records, staff_invitations, stripe_webhook_events and the
-- sequence task_stage_events_id_seq. The access rules block them today, but in a shared
-- app a right that is not needed is one rule mistake away from a leak between agencies.
--
-- What it does, in one statement (all or nothing):
--   1. Checks that every table, view and sequence in public is in the list below. If one
--      is not, it stops and changes nothing, naming it (a new table must be added here
--      with the rights its migration gives).
--   2. On each of them: takes away every right of anon, authenticated and PUBLIC
--      (including TRUNCATE, REFERENCES, TRIGGER and MAINTAIN, and every column right),
--      then gives back exactly the list. The list is what running every migration on a
--      project without automatic rights gives (the test project): the same screens and
--      functions keep every right they use, on live and on the test project.
--   3. Stops automatic rights for anon and authenticated on new tables, sequences and
--      functions made later by the role running this (postgres, in the SQL Editor and
--      the migration runner), and the automatic "everyone may run it" right on new
--      functions. Every new migration already states its own grants (AGENTS.md).
-- service_role (the Edge Functions and the server) is not changed. Rights on functions
-- that exist today are not changed either.
--
-- The result is the same whichever project it runs on. A second run changes nothing.
-- lock_timeout 5s: if the live app holds a table for longer, it stops and changes nothing.
--
-- UNDO (what live loses; grant it back to undo):
--   grant all on public.agency_profiles, public.agency_records, public.staff_invitations,
--     public.stripe_webhook_events to anon, authenticated;
--   grant all on sequence public.task_stage_events_id_seq to anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on tables to anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on functions to anon, authenticated;
--   alter default privileges for role postgres grant execute on functions to public;
-- (The test project had none of these, so on it the undo is to do nothing.)

do $rights$
declare
  item record;
  unknown text;
  missing text;
begin
  perform set_config('lock_timeout', '5s', true);

  drop table if exists pg_temp.table_rights;
  create temp table table_rights (
    relation text not null,           -- public.<name>
    kind text not null,               -- table or sequence
    grantee text,                     -- null: no rights at all for anon or authenticated
    table_rights text,                -- e.g. 'select, insert'
    column_rights text,               -- e.g. 'update'
    columns text                      -- e.g. 'availability'
  ) on commit drop;

  insert into table_rights values
    ('public.agency_customer_invitations', 'table', 'authenticated', 'select', null, null),
    ('public.agency_email_activity', 'table', 'authenticated', 'select', null, null),
    ('public.agency_email_settings', 'table', null, null, null, null),
    ('public.agency_number_sequences', 'table', null, null, null, null),
    ('public.agency_private_settings', 'table', 'authenticated', 'select, insert, update', null, null),
    ('public.agency_profiles', 'table', 'authenticated', 'select, update', null, null),
    ('public.agency_records', 'table', 'authenticated', 'select, insert, update, delete', null, null),
    ('public.agency_remote_work_profiles', 'table', 'authenticated', 'select', 'update',
      'preferred_communication, remote_location, timezone, updated_at, working_days, working_hours_end, working_hours_start'),
    ('public.agency_remote_work_settings', 'table', 'authenticated', 'select', 'update',
      'default_timezone, default_work_arrangement, default_working_days, default_working_hours_end, default_working_hours_start, enabled, updated_at, updated_by'),
    ('public.agency_staff_availability', 'table', 'authenticated', 'select', 'update', 'availability'),
    ('public.auth_security_audit', 'table', 'authenticated', 'select', null, null),
    ('public.auth_security_settings', 'table', 'authenticated', 'select', null, null),
    ('public.backup_runs', 'table', 'authenticated', 'select', null, null),
    ('public.client_request_links', 'table', 'authenticated', 'select', null, null),
    ('public.notification_settings', 'table', 'authenticated', 'select, insert', 'update', 'off_kinds, updated_at, user_id'),
    ('public.notifications', 'table', 'authenticated', 'select', 'update', 'read_at'),
    ('public.platform_audit', 'table', null, null, null, null),
    ('public.platform_owners', 'table', null, null, null, null),
    ('public.request_link_sessions', 'table', null, null, null, null),
    ('public.staff_invitations', 'table', 'authenticated', 'select', null, null),
    ('public.stripe_webhook_events', 'table', null, null, null, null),
    ('public.task_assignment_history', 'table', null, null, null, null),
    ('public.task_stage_events', 'table', 'authenticated', 'select', null, null),
    ('public.task_stage_events_id_seq', 'sequence', null, null, null, null),
    ('public.user_account_profiles', 'table', 'authenticated', 'select', 'update',
      'avatar_url, display_name, security_notifications_enabled, username'),
    ('public.workspace_members', 'table', 'authenticated', 'select', null, null),
    ('public.workspaces', 'table', 'authenticated', null, 'select', 'id, name, slug');

  -- 1. Every table, view and sequence in public must be in the list, and every one in the
  --    list must exist.
  select string_agg(c.relname, ', ' order by c.relname) into unknown
  from pg_class c
  where c.relnamespace = 'public'::regnamespace
    and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    and not exists (select 1 from table_rights t where t.relation = 'public.' || c.relname);
  if unknown is not null then
    raise exception 'Nothing was changed. These tables or sequences in public are not in this migration''s list: %.', unknown;
  end if;
  select string_agg(t.relation, ', ' order by t.relation) into missing
  from (select distinct relation from table_rights) t
  where to_regclass(t.relation) is null;
  if missing is not null then
    raise exception 'Nothing was changed. These tables or sequences are missing: %.', missing;
  end if;

  -- 2. Take everything away from anon, authenticated and PUBLIC, then give back the list.
  for item in select distinct relation, kind from table_rights order by relation loop
    execute format('revoke all on %s %s from public, anon, authenticated',
      case when item.kind = 'sequence' then 'sequence' else 'table' end, item.relation);
  end loop;
  for item in select * from table_rights where grantee is not null order by relation loop
    if item.table_rights is not null then
      execute format('grant %s on table %s to %I', item.table_rights, item.relation, item.grantee);
    end if;
    if item.column_rights is not null then
      execute format('grant %s (%s) on table %s to %I', item.column_rights, item.columns, item.relation, item.grantee);
    end if;
  end loop;

  -- 3. No automatic rights for anon and authenticated on what is made later.
  execute format('alter default privileges for role %I in schema public revoke all on tables from anon, authenticated', current_user);
  execute format('alter default privileges for role %I in schema public revoke all on sequences from anon, authenticated', current_user);
  execute format('alter default privileges for role %I in schema public revoke all on functions from anon, authenticated', current_user);
  execute format('alter default privileges for role %I revoke execute on functions from public', current_user);
end
$rights$;
