-- Workspaces, step 3 of docs/workspaces-plan.md: every business table gets workspace_id.
-- Requires 20270121000000_workspaces.sql (the workspaces table and workspace 1).
--
-- What it does
--   * 17 tables get workspace_id: not empty, default workspace 1
--     (00000000-0000-0000-0000-000000000001), linked to workspaces. Removing a workspace
--     that still has rows is refused (on delete restrict); business data is never deleted
--     with it. The tables: the 16 marked "add workspace_id", "one row per workspace" or
--     "per person per workspace" in section 3.1, and agency_number_sequences.
--     Not given one: agency_profiles and user_account_profiles (a person's identity),
--     auth_security_settings (split into platform and workspace parts in a later step),
--     stripe_webhook_events (stays global), and the workspace tables themselves.
--   * Every existing row becomes workspace 1 WITHOUT being rewritten: Postgres stores a
--     constant default once and shows it for every old row. No row is updated, so no
--     trigger runs: updated_at, numbers, notifications, history and emails stay as they are.
--   * <table>_00_workspace_guard, one trigger per table (workspace_row_guard()):
--       - refuses changing workspace_id on a saved row, for everyone;
--       - until the access rules check the workspace (step 7), refuses every save
--         (add, change, delete) by a browser user of a row in any workspace but
--         workspace 1. "Browser user" is read from the sign-in token, so it holds inside
--         database functions they call too (security definer functions change the
--         database user, not the token). The server (service_role, the SQL Editor,
--         migrations) is not limited.
--   * agency_records_sync_workspace_name: when the workspace's WorkspaceSettings record
--     (the oldest one, as the app reads it) is saved with a new workspace name, that
--     workspace's workspaces.name changes in the same save. The slug never changes. A
--     blank name keeps the current one. Workspace 1's name is brought up to date once
--     here, in case Settings changed it after 20270121000000 ran.
--
-- Safety
--   * lock_timeout 5s: if the live app holds a table for longer, the migration stops
--     with "canceling statement due to lock timeout" and changes nothing. Run it again later.
--   * All table changes are one statement (a DO block): it is done completely or not at
--     all, even outside a transaction. The functions above it change no data.
--   * Safe to run twice: "add column if not exists", "drop trigger if exists", "or replace".
--
-- How step 7 removes the "workspace 1 only" lock: step 7 changes the browser part of
-- workspace_row_guard() (one function, so every table at once) from "only workspace 1"
-- to "only a workspace you are an active member of and that can be saved to"
-- (is_workspace_member and workspace_writable). The access rules then check the same in
-- WITH CHECK, and database functions stay covered by the trigger until step 8 makes each
-- of them check its own workspace. The "never move a row" part stays for good.

-- ---------------------------------------------------------------------------
-- 1. The guard
-- ---------------------------------------------------------------------------

create or replace function public.workspace_row_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  row_workspace uuid;
  claims jsonb;
  token_role text;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'A saved row cannot be moved to another workspace (%).', tg_table_name
      using errcode = '42501';
  end if;

  row_workspace := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
  if row_workspace is not distinct from public.workspace_one_id() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  begin
    claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  exception when others then
    claims := null;
  end;
  token_role := coalesce(claims ->> 'role', nullif(current_setting('request.jwt.claim.role', true), ''));

  if current_user::text in ('anon', 'authenticated')
     or (token_role is not null and token_role <> 'service_role')
     or (claims is not null and claims <> '{}'::jsonb and token_role is null) then
    raise exception 'This can be saved only in workspace 1 for now (%).', tg_table_name
      using errcode = '42501', hint = 'workspace_one_only';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.workspace_row_guard() from public, anon, authenticated;
grant execute on function public.workspace_row_guard() to service_role;

-- ---------------------------------------------------------------------------
-- 2. The workspace name follows Settings
-- ---------------------------------------------------------------------------

-- The workspace name a WorkspaceSettings record gives, or null when it gives none.
create or replace function public.workspace_name_from_settings(settings jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(
    nullif(btrim(settings ->> 'workspace_name'), ''),
    nullif(btrim(settings ->> 'legal_name'), ''));
$$;

revoke all on function public.workspace_name_from_settings(jsonb) from public, anon, authenticated;
grant execute on function public.workspace_name_from_settings(jsonb) to service_role;

create or replace function public.sync_workspace_name()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  first_record text;
  wanted text;
begin
  -- Only the record the app shows: the oldest WorkspaceSettings of this workspace.
  select r.record_id into first_record
  from public.agency_records r
  where r.entity = 'WorkspaceSettings' and r.workspace_id = new.workspace_id
  order by r.created_at, r.record_id
  limit 1;
  if first_record is distinct from new.record_id then
    return null;
  end if;

  wanted := public.workspace_name_from_settings(new.payload);
  if wanted is not null then
    update public.workspaces
       set name = wanted, updated_at = now()
     where id = new.workspace_id and name is distinct from wanted;
  end if;
  return null;
end;
$$;

revoke all on function public.sync_workspace_name() from public, anon, authenticated;
grant execute on function public.sync_workspace_name() to service_role;

-- ---------------------------------------------------------------------------
-- 3. The columns and triggers, all in one statement
-- ---------------------------------------------------------------------------

do $step3$
declare
  workspace_tables constant text[] := array[
    'agency_records',
    'staff_invitations',
    'agency_customer_invitations',
    'agency_email_settings',
    'agency_private_settings',
    'auth_security_audit',
    'agency_remote_work_settings',
    'agency_remote_work_profiles',
    'agency_staff_availability',
    'agency_number_sequences',
    'agency_email_activity',
    'client_request_links',
    'request_link_sessions',
    'notifications',
    'notification_settings',
    'task_stage_events',
    'task_assignment_history'];
  item text;
  missing text;
  settings jsonb;
  wanted text;
begin
  perform set_config('lock_timeout', '5s', true);

  if to_regclass('public.workspaces') is null
     or not exists (select 1 from public.workspaces where id = public.workspace_one_id()) then
    raise exception 'Nothing was changed. Workspace 1 is missing: run 20270121000000_workspaces.sql first.';
  end if;
  select string_agg(t, ', ') into missing from unnest(workspace_tables) t where to_regclass('public.' || t) is null;
  if missing is not null then
    raise exception 'Nothing was changed. These tables are missing: %.', missing;
  end if;

  foreach item in array workspace_tables loop
    execute format(
      'alter table public.%I add column if not exists workspace_id uuid not null default %L::uuid references public.workspaces(id) on delete restrict',
      item, public.workspace_one_id());
    execute format('drop trigger if exists %I on public.%I', item || '_00_workspace_guard', item);
    execute format(
      'create trigger %I before insert or update or delete on public.%I for each row execute function public.workspace_row_guard()',
      item || '_00_workspace_guard', item);
  end loop;

  drop trigger if exists agency_records_sync_workspace_name on public.agency_records;
  create trigger agency_records_sync_workspace_name
    after insert or update on public.agency_records
    for each row
    when (new.entity = 'WorkspaceSettings')
    execute function public.sync_workspace_name();

  -- Workspace 1's name as Settings has it now (no change when it is already the same).
  select r.payload into settings
  from public.agency_records r
  where r.entity = 'WorkspaceSettings' and r.workspace_id = public.workspace_one_id()
  order by r.created_at, r.record_id
  limit 1;
  wanted := public.workspace_name_from_settings(settings);
  if wanted is not null then
    update public.workspaces
       set name = wanted, updated_at = now()
     where id = public.workspace_one_id() and name is distinct from wanted;
  end if;
end
$step3$;
