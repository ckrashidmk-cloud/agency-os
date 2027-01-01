-- Workspaces, step 7 of docs/workspaces-plan.md: every access rule on the tables in public
-- checks the row's own workspace. Requires 20270125000000_workspace_roles.sql,
-- 20270126000000_policy_speed.sql and 20270127000000_table_rights.sql.
--
-- 1. Helpers (security definer; each reads the signed-in person's own memberships only,
--    never a value the browser sends about who they are; each returns one answer for the
--    whole query, so the rules call them as (select …), once per query):
--      my_workspace_ids()            workspaces where I am an active member, the workspace
--                                    is open (trial, active, read_only) and my sign-in passes
--      my_staff_workspace_ids()      … where my role is admin or user (staff)
--      my_admin_workspace_ids()      … where my role is admin
--      my_customer_workspace_ids()   … where I am a customer with a client
--      my_writable_workspace_ids()   workspaces I have a membership in (any status) that can
--                                    be saved to: active or trial. read_only, suspended,
--                                    closed and pending_approval cannot.
--      my_joined_workspace_ids()     workspaces I have a membership in (any status) that are
--                                    open. Only for my own rows (my notifications and their
--                                    settings), which need no role, as before.
--      my_workspace_roles()          {workspace: my role} for my_workspace_ids()
--      my_portal_clients()           {workspace: my client} for my_customer_workspace_ids():
--                                    a customer's client always comes from the membership of
--                                    that same workspace
--      my_owned_portal_clients()     the same, only where I am the client's owner
--      my_admin_people_ids(ws)       people with a membership (any status) in ws, if I am an
--                                    admin there; with null, in every workspace where I am
--                                    an admin
--      workspace_writable(ws)        ws is active or trial (for a signed-in person: only a
--                                    workspace they have a membership in)
--      is_platform_owner()           in platform_owners AND signed in with two-step login
--                                    (aal2). No access rule gives it anything: platform
--                                    owners read no business row.
--    A role in one workspace never counts in another: each list is per workspace, and each
--    rule compares the row's own workspace_id with it. For workspace 1 the lists also
--    require the person's agency_profiles row to match their membership exactly (as the
--    step 6 role checks do), so if the two ever differ, access is refused.
--
-- 2. The 38 access rules on tables in public. Each one:
--      * checks the row's workspace_id against the list for the role it needs;
--      * on every save (WITH CHECK of add and change, and USING of delete) also needs the
--        row's workspace to be writable. Reading stays allowed in read_only. (Not for a
--        person's own name, username and photo in user_account_profiles: they belong to no
--        workspace, and need only an open membership of some workspace, as before.)
--      * where it calls a function that looks up another record by id
--        (is_agency_resource_assigned, is_agency_post_client_assignee, can_see_lead,
--        can_delete_post_media, task_reviewer_unchanged, is_agency_manager_of,
--        is_agency_team_task_assignment for someone else): those functions still think only
--        of workspace 1 until step 8, so that part of the rule also needs
--        workspace_id = workspace 1. A matching id can never open another agency's row.
--        The parts that compare the row with the signed-in person alone (my own task,
--        time entry, lead, payslip, User record) work in every workspace.
--      * agency_profiles and user_account_profiles (a person's identity, no workspace):
--        an admin reads only people with a membership in a workspace where they are admin.
--        Changing roles and status (agency_profiles_admin_update) stays as today, workspace
--        1's admins only, and only for people in workspace 1.
--      * auth_security_settings (project-wide sign-in settings, no workspace until it is
--        split) and backup_runs (the whole-database backup's history; its workspace_id is
--        a text label, 'default', not a workspace): workspace 1's admins only, as today.
--        The per-workspace backup (plan 7.2) replaces this before step 12.
--      * workspace_members_read_own and workspaces_read_own are checked and left as they
--        are: own memberships, and id, name and slug of own workspaces.
--    Written out in full below: each rule's current text (the undo) and its new text.
--
-- 3. The step 3 lock stays: workspace_row_guard() still refuses every save by a browser
--    user (also inside the database functions they call) outside workspace 1. It is
--    removed only after steps 8 to 11. New here: such a save in workspace 1 also needs
--    workspace 1 to be writable, so read-only covers the database functions too.
--
-- Storage rules (storage.objects) are not changed: they wait for step 9. They call the
-- workspace 1 role checks, so a person who is a member of another workspace only gets
-- nothing from storage.
--
-- How it checks before it changes anything: as 20270126000000_policy_speed.sql. For each
-- rule the database's copy must be exactly the current text below (compared in the
-- database's own standard form), with the same command and roles; if one is not, if one
-- is missing, or if there is an access rule in public that is not in the list, it stops
-- and changes nothing, naming it. A rule already in its new form is left as it is, so a
-- second run changes nothing.
--
-- UNDO: run this file again with, first in the same transaction,
--   select set_config('agency.workspace_rules_undo', 'on', true);
-- It puts back every rule's previous text and the previous workspace_row_guard(). The
-- helpers stay (nothing uses them then).
--
-- Safety: lock_timeout 5s (stops cleanly when the live app is busy). The helpers change
-- no data. Every rule and the guard change in one statement (the DO block): done
-- completely or not at all.

select set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------

-- My memberships that open their workspace (the rows behind the lists below).
create or replace function public.my_open_memberships()
returns table (workspace_id uuid, role text, client_record_id text, customer_owner boolean, writable boolean)
language sql
stable
security definer
set search_path = public
as $$
  select m.workspace_id, m.role, m.client_record_id, m.customer_owner, w.status in ('active', 'trial')
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid()
    and m.status = 'active'
    and w.status in ('trial', 'active', 'read_only')
    and (m.role <> 'customer' or m.client_record_id is not null)
    and public.workspace_sign_in_ok()
    and (m.workspace_id <> public.workspace_one_id() or public.workspace_one_profile_matches());
$$;

revoke all on function public.my_open_memberships() from public, anon, authenticated;
grant execute on function public.my_open_memberships() to service_role;

create or replace function public.my_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(o.workspace_id order by o.workspace_id), '{}') from public.my_open_memberships() o;
$$;

create or replace function public.my_staff_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(o.workspace_id order by o.workspace_id), '{}') from public.my_open_memberships() o
  where o.role in ('admin', 'user');
$$;

create or replace function public.my_admin_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(o.workspace_id order by o.workspace_id), '{}') from public.my_open_memberships() o
  where o.role = 'admin';
$$;

create or replace function public.my_customer_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(o.workspace_id order by o.workspace_id), '{}') from public.my_open_memberships() o
  where o.role = 'customer';
$$;

create or replace function public.my_joined_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(m.workspace_id order by m.workspace_id), '{}')
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid()
    and w.status in ('trial', 'active', 'read_only');
$$;

create or replace function public.my_writable_workspace_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(m.workspace_id order by m.workspace_id), '{}')
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid()
    and w.status in ('trial', 'active');
$$;

create or replace function public.my_workspace_roles()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(o.workspace_id::text, o.role), '{}'::jsonb) from public.my_open_memberships() o;
$$;

create or replace function public.my_portal_clients()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(o.workspace_id::text, o.client_record_id), '{}'::jsonb) from public.my_open_memberships() o
  where o.role = 'customer';
$$;

create or replace function public.my_owned_portal_clients()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(o.workspace_id::text, o.client_record_id), '{}'::jsonb) from public.my_open_memberships() o
  where o.role = 'customer' and o.customer_owner;
$$;

create or replace function public.my_admin_people_ids(only_workspace uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct m.user_id), '{}')
  from public.workspace_members m
  where m.workspace_id = any (public.my_admin_workspace_ids())
    and (only_workspace is null or m.workspace_id = only_workspace);
$$;

create or replace function public.workspace_writable(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.workspaces w
    where w.id = ws
      and w.status in ('active', 'trial')
      and (auth.uid() is null
        or exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = auth.uid())));
$$;

create or replace function public.is_platform_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    and exists (select 1 from public.platform_owners p where p.user_id = auth.uid());
$$;

-- Each answers only about the signed-in person, so signed-in people may call them.
revoke all on function public.my_workspace_ids() from public, anon;
grant execute on function public.my_workspace_ids() to authenticated, service_role;
revoke all on function public.my_staff_workspace_ids() from public, anon;
grant execute on function public.my_staff_workspace_ids() to authenticated, service_role;
revoke all on function public.my_admin_workspace_ids() from public, anon;
grant execute on function public.my_admin_workspace_ids() to authenticated, service_role;
revoke all on function public.my_customer_workspace_ids() from public, anon;
grant execute on function public.my_customer_workspace_ids() to authenticated, service_role;
revoke all on function public.my_joined_workspace_ids() from public, anon;
grant execute on function public.my_joined_workspace_ids() to authenticated, service_role;
revoke all on function public.my_writable_workspace_ids() from public, anon;
grant execute on function public.my_writable_workspace_ids() to authenticated, service_role;
revoke all on function public.my_workspace_roles() from public, anon;
grant execute on function public.my_workspace_roles() to authenticated, service_role;
revoke all on function public.my_portal_clients() from public, anon;
grant execute on function public.my_portal_clients() to authenticated, service_role;
revoke all on function public.my_owned_portal_clients() from public, anon;
grant execute on function public.my_owned_portal_clients() to authenticated, service_role;
revoke all on function public.my_admin_people_ids(uuid) from public, anon;
grant execute on function public.my_admin_people_ids(uuid) to authenticated, service_role;
revoke all on function public.workspace_writable(uuid) from public, anon;
grant execute on function public.workspace_writable(uuid) to authenticated, service_role;
revoke all on function public.is_platform_owner() from public, anon;
grant execute on function public.is_platform_owner() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2 and 3. The access rules and the guard, in one statement
-- ---------------------------------------------------------------------------

do $rules$
declare
  undo boolean := coalesce(current_setting('agency.workspace_rules_undo', true), '') = 'on';
  item record;
  current_rule record;
  unknown text;
  probe_using text;
  probe_check text;
  from_using text;
  from_check text;
  to_using text;
  to_check text;
  changed integer := 0;
  guard_before text := $guard_before$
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
$guard_before$;
  guard_after text := $guard_after$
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

  begin
    claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  exception when others then
    claims := null;
  end;
  token_role := coalesce(claims ->> 'role', nullif(current_setting('request.jwt.claim.role', true), ''));

  -- The server (service_role, the SQL Editor, migrations) is not limited.
  if not (current_user::text in ('anon', 'authenticated')
     or (token_role is not null and token_role <> 'service_role')
     or (claims is not null and claims <> '{}'::jsonb and token_role is null)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- A browser user, or a database function they called: workspace 1 only until steps 8
  -- to 11 are done (the access rules already check the workspace themselves) ...
  if row_workspace is distinct from public.workspace_one_id() then
    raise exception 'This can be saved only in workspace 1 for now (%).', tg_table_name
      using errcode = '42501', hint = 'workspace_one_only';
  end if;
  -- ... and only while it can be saved to (active or trial).
  if not public.workspace_writable(row_workspace) then
    raise exception 'This workspace is read-only: nothing can be saved (%).', tg_table_name
      using errcode = '42501', hint = 'workspace_read_only';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
$guard_after$;
begin
  perform set_config('lock_timeout', '5s', true);
  -- Names in the rules are read as the migrations wrote them (public first).
  perform set_config('search_path', 'public', true);
  drop table if exists pg_temp.workspace_rules;
  create temp table workspace_rules (
    table_name text not null,
    policy_name text not null,
    command text not null,
    roles text not null,
    old_using text,
    old_check text,
    new_using text,
    new_check text
  ) on commit drop;
  insert into workspace_rules values
    ('public.agency_customer_invitations', 'agency_customer_invitations_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.agency_customer_invitations', 'agency_customer_invitations_owner_read', 'SELECT', '{authenticated}',
      $q$is_active_portal_client_owner(client_record_id)$q$,
      null,
      $q$((workspace_id = ANY ((select my_customer_workspace_ids())::uuid[])) AND (client_record_id = ((select my_owned_portal_clients()) ->> (workspace_id)::text)))$q$,
      null),
    ('public.agency_email_activity', 'agency_email_activity_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.agency_private_settings', 'agency_private_settings_admin_insert', 'INSERT', '{authenticated}',
      null,
      $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$,
      null,
      $q$((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.agency_private_settings', 'agency_private_settings_admin_read', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.agency_private_settings', 'agency_private_settings_admin_update', 'UPDATE', '{authenticated}',
      $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$,
      $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      $q$((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.agency_profiles', 'agency_profiles_admin_update', 'UPDATE', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      $q$(select is_agency_admin())$q$,
      $q$(id = ANY ((select my_admin_people_ids((select workspace_one_id())))::uuid[]))$q$,
      $q$((id = ANY ((select my_admin_people_ids((select workspace_one_id())))::uuid[])) AND ((select workspace_one_id()) = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.agency_profiles', 'agency_profiles_read_self_or_admin', 'SELECT', '{authenticated}',
      $q$((id = (select auth.uid())) OR ((select is_active_agency_staff()) AND ((select is_agency_admin()) OR is_agency_manager_of(id))))$q$,
      null,
      $q$((id = (select auth.uid())) OR (id = ANY ((select my_admin_people_ids(NULL::uuid))::uuid[])) OR (((select workspace_one_id()) = ANY ((select my_staff_workspace_ids())::uuid[])) AND is_agency_manager_of(id)))$q$,
      null),
    ('public.agency_records', 'agency_records_admin_delete', 'DELETE', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$,
      null),
    ('public.agency_records', 'agency_records_customer_insert', 'INSERT', '{authenticated}',
      null,
      $q$((select is_active_agency_customer()) AND (((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND (COALESCE((payload ->> 'status'::text), 'draft'::text) = 'draft'::text)) OR ((entity = 'ClientProfileChangeRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND (COALESCE((payload ->> 'status'::text), 'pending'::text) = 'pending'::text))))$q$,
      null,
      $q$((workspace_id = ANY ((select my_customer_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND (((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text)) AND (COALESCE((payload ->> 'status'::text), 'draft'::text) = 'draft'::text)) OR ((entity = 'ClientProfileChangeRequest'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text)) AND (COALESCE((payload ->> 'status'::text), 'pending'::text) = 'pending'::text))))$q$),
    ('public.agency_records', 'agency_records_customer_read', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_customer()) AND (((entity = ANY (ARRAY['ClientPortalProfile'::text, 'JobRequest'::text, 'JobWorkItem'::text, 'JobDelivery'::text, 'JobHoursSummary'::text, 'ClientProfileChangeRequest'::text, 'PortalService'::text, 'PortalPost'::text, 'RequestComment'::text])) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR (entity = 'PortalService'::text)))$q$,
      null,
      $q$((workspace_id = ANY ((select my_customer_workspace_ids())::uuid[])) AND (((entity = ANY (ARRAY['ClientPortalProfile'::text, 'JobRequest'::text, 'JobWorkItem'::text, 'JobDelivery'::text, 'JobHoursSummary'::text, 'ClientProfileChangeRequest'::text, 'PortalService'::text, 'PortalPost'::text, 'RequestComment'::text])) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text))) OR (entity = 'PortalService'::text)))$q$,
      null),
    ('public.agency_records', 'agency_records_customer_update', 'UPDATE', '{authenticated}',
      $q$((select is_active_agency_customer()) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$,
      $q$((select is_active_agency_customer()) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$,
      $q$((workspace_id = ANY ((select my_customer_workspace_ids())::uuid[])) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text)) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$,
      $q$((workspace_id = ANY ((select my_customer_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = ((select my_portal_clients()) ->> (workspace_id)::text)) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$),
    ('public.agency_records', 'agency_records_insert_member', 'INSERT', '{authenticated}',
      null,
      $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'Task'::text) AND is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND ((payload ->> 'by'::text) = ((select auth.uid()))::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'Project'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND ((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) OR ((entity = 'Task'::text) AND ((((payload ->> 'assigned_to'::text) = ((select auth.uid()))::text) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text))) OR ((workspace_id = (select workspace_one_id())) AND is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND ((payload ->> 'by'::text) = ((select auth.uid()))::text) AND (workspace_id = (select workspace_one_id())) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'Project'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$),
    ('public.agency_records', 'agency_records_read_active_members', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'Project'::text) AND is_agency_resource_assigned('Project'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND is_agency_resource_assigned('Client'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND is_agency_post_client_assignee(record_id)) OR ((entity = 'IncentiveTarget'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Payslip'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text) AND ((payload ->> 'status'::text) = ANY (ARRAY['approved'::text, 'part_paid'::text, 'paid'::text]))) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'Task'::text, 'Project'::text, 'Client'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'StaffSettings'::text, 'IncentiveTarget'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text]))))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND ((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND ((((payload ->> 'assigned_to'::text) = ((select auth.uid()))::text) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text)) OR ((workspace_id = (select workspace_one_id())) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))))) OR ((entity = 'Project'::text) AND (workspace_id = (select workspace_one_id())) AND is_agency_resource_assigned('Project'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND (workspace_id = (select workspace_one_id())) AND is_agency_resource_assigned('Client'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND (workspace_id = (select workspace_one_id())) AND is_agency_post_client_assignee(record_id)) OR ((entity = 'IncentiveTarget'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Payslip'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text) AND ((payload ->> 'status'::text) = ANY (ARRAY['approved'::text, 'part_paid'::text, 'paid'::text]))) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND (workspace_id = (select workspace_one_id())) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'Task'::text, 'Project'::text, 'Client'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'StaffSettings'::text, 'IncentiveTarget'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text]))))$q$,
      null),
    ('public.agency_records', 'agency_records_staff_delete_own_post_media', 'DELETE', '{authenticated}',
      $q$((select is_active_agency_staff()) AND (entity = 'MediaAsset'::text) AND can_delete_post_media((payload ->> 'post_id'::text)))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND (workspace_id = (select workspace_one_id())) AND (entity = 'MediaAsset'::text) AND can_delete_post_media((payload ->> 'post_id'::text)))$q$,
      null),
    ('public.agency_records', 'agency_records_update_member', 'UPDATE', '{authenticated}',
      $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$,
      $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text) AND ((payload ->> 'role'::text) = ( SELECT agency_profiles.role
   FROM agency_profiles
  WHERE (agency_profiles.id = (select auth.uid()))))) OR ((entity = 'Task'::text) AND ((is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)) OR task_reviewer_unchanged(record_id, (payload ->> 'reviewer_id'::text)))) OR (((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text) AND task_reviewer_unchanged(record_id, ((select auth.uid()))::text)))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND ((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND ((((payload ->> 'assigned_to'::text) = ((select auth.uid()))::text) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text)) OR ((workspace_id = (select workspace_one_id())) AND is_agency_team_task_assignment((payload ->> 'assigned_to'::text))))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND (workspace_id = (select workspace_one_id())) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND ((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text) AND ((payload ->> 'role'::text) = ((select my_workspace_roles()) ->> (workspace_id)::text))) OR ((entity = 'Task'::text) AND ((((payload ->> 'assigned_to'::text) = ((select auth.uid()))::text) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text))) OR ((workspace_id = (select workspace_one_id())) AND ((is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)) OR task_reviewer_unchanged(record_id, (payload ->> 'reviewer_id'::text)))) OR (((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text) AND task_reviewer_unchanged(record_id, ((select auth.uid()))::text)))))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND (workspace_id = (select workspace_one_id())) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$),
    ('public.agency_remote_work_profiles', 'agency_remote_work_profiles_read_self_or_admin', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND ((staff_id = (select auth.uid())) OR (workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))))$q$,
      null),
    ('public.agency_remote_work_profiles', 'agency_remote_work_profiles_update_self', 'UPDATE', '{authenticated}',
      $q$((select is_active_agency_staff()) AND (staff_id = (select auth.uid())))$q$,
      $q$((select is_active_agency_staff()) AND (staff_id = (select auth.uid())))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (staff_id = (select auth.uid())))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND (staff_id = (select auth.uid())))$q$),
    ('public.agency_remote_work_settings', 'agency_remote_work_settings_admin_update', 'UPDATE', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      $q$(select is_agency_admin())$q$,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      $q$((workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.agency_remote_work_settings', 'agency_remote_work_settings_read_member', 'SELECT', '{authenticated}',
      $q$(select is_active_agency_staff())$q$,
      null,
      $q$(workspace_id = ANY ((select my_staff_workspace_ids())::uuid[]))$q$,
      null),
    ('public.agency_staff_availability', 'agency_staff_availability_read_authorized', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin()) OR is_agency_manager_of(staff_id)))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND ((staff_id = (select auth.uid())) OR (workspace_id = ANY ((select my_admin_workspace_ids())::uuid[])) OR ((workspace_id = (select workspace_one_id())) AND is_agency_manager_of(staff_id))))$q$,
      null),
    ('public.agency_staff_availability', 'agency_staff_availability_update_self_or_admin', 'UPDATE', '{authenticated}',
      $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$,
      $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND ((staff_id = (select auth.uid())) OR (workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))))$q$,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])) AND ((staff_id = (select auth.uid())) OR (workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))))$q$),
    ('public.auth_security_audit', 'auth_security_audit_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.auth_security_audit', 'auth_security_audit_read_own', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_member()) AND ((actor_id = (select auth.uid())) OR (target_user_id = (select auth.uid())) OR (select is_agency_admin())))$q$,
      null,
      $q$((workspace_id = ANY ((select my_workspace_ids())::uuid[])) AND ((actor_id = (select auth.uid())) OR (target_user_id = (select auth.uid())) OR (workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))))$q$,
      null),
    ('public.auth_security_settings', 'auth_security_settings_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$((select workspace_one_id()) = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.backup_runs', 'backup_runs_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$((select workspace_one_id()) = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.client_request_links', 'client_request_links_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.notification_settings', 'notification_settings_insert_own', 'INSERT', '{authenticated}',
      null,
      $q$(user_id = (select auth.uid()))$q$,
      null,
      $q$((user_id = (select auth.uid())) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.notification_settings', 'notification_settings_read_own', 'SELECT', '{authenticated}',
      $q$(user_id = (select auth.uid()))$q$,
      null,
      $q$((user_id = (select auth.uid())) AND (workspace_id = ANY ((select my_joined_workspace_ids())::uuid[])))$q$,
      null),
    ('public.notification_settings', 'notification_settings_update_own', 'UPDATE', '{authenticated}',
      $q$(user_id = (select auth.uid()))$q$,
      $q$(user_id = (select auth.uid()))$q$,
      $q$((user_id = (select auth.uid())) AND (workspace_id = ANY ((select my_joined_workspace_ids())::uuid[])))$q$,
      $q$((user_id = (select auth.uid())) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.notifications', 'notifications_mark_own', 'UPDATE', '{authenticated}',
      $q$(recipient_id = (select auth.uid()))$q$,
      $q$(recipient_id = (select auth.uid()))$q$,
      $q$((recipient_id = (select auth.uid())) AND (workspace_id = ANY ((select my_joined_workspace_ids())::uuid[])))$q$,
      $q$((recipient_id = (select auth.uid())) AND (workspace_id = ANY ((select my_writable_workspace_ids())::uuid[])))$q$),
    ('public.notifications', 'notifications_read_own', 'SELECT', '{authenticated}',
      $q$(recipient_id = (select auth.uid()))$q$,
      null,
      $q$((recipient_id = (select auth.uid())) AND (workspace_id = ANY ((select my_joined_workspace_ids())::uuid[])))$q$,
      null),
    ('public.staff_invitations', 'staff_invitations_admin_read', 'SELECT', '{authenticated}',
      $q$(select is_agency_admin())$q$,
      null,
      $q$(workspace_id = ANY ((select my_admin_workspace_ids())::uuid[]))$q$,
      null),
    ('public.task_stage_events', 'task_stage_events_read', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_staff()) AND (EXISTS ( SELECT 1
   FROM agency_records task
  WHERE ((task.entity = 'Task'::text) AND (task.record_id = task_stage_events.task_id)))))$q$,
      null,
      $q$((workspace_id = ANY ((select my_staff_workspace_ids())::uuid[])) AND (EXISTS ( SELECT 1
   FROM agency_records task
  WHERE ((task.workspace_id = task_stage_events.workspace_id) AND (task.entity = 'Task'::text) AND (task.record_id = task_stage_events.task_id)))))$q$,
      null),
    ('public.user_account_profiles', 'user_account_profiles_read_self_or_admin', 'SELECT', '{authenticated}',
      $q$((select is_active_agency_member()) AND ((user_id = (select auth.uid())) OR (select is_agency_admin())))$q$,
      null,
      $q$(((user_id = (select auth.uid())) AND (cardinality((select my_workspace_ids())) > 0)) OR (user_id = ANY ((select my_admin_people_ids(NULL::uuid))::uuid[])))$q$,
      null),
    ('public.user_account_profiles', 'user_account_profiles_update_self', 'UPDATE', '{authenticated}',
      $q$((user_id = (select auth.uid())) AND (select is_active_agency_member()))$q$,
      $q$((user_id = (select auth.uid())) AND (select is_active_agency_member()))$q$,
      $q$((user_id = (select auth.uid())) AND (cardinality((select my_workspace_ids())) > 0))$q$,
      $q$((user_id = (select auth.uid())) AND (cardinality((select my_workspace_ids())) > 0))$q$),
    ('public.workspace_members', 'workspace_members_read_own', 'SELECT', '{authenticated}',
      $q$(user_id = (select auth.uid()))$q$,
      null,
      $q$(user_id = (select auth.uid()))$q$,
      null),
    ('public.workspaces', 'workspaces_read_own', 'SELECT', '{authenticated}',
      $q$(EXISTS ( SELECT 1
   FROM workspace_members m
  WHERE ((m.workspace_id = workspaces.id) AND (m.user_id = (select auth.uid())))))$q$,
      null,
      $q$(EXISTS ( SELECT 1
   FROM workspace_members m
  WHERE ((m.workspace_id = workspaces.id) AND (m.user_id = (select auth.uid())))))$q$,
      null);

  -- Every access rule in public must be in the list.
  select string_agg(p.tablename || ' ' || p.policyname, ', ' order by p.tablename, p.policyname)
    into unknown
  from pg_policies p
  where p.schemaname = 'public'
    and not exists (
      select 1 from workspace_rules r
      where r.table_name = 'public.' || p.tablename and r.policy_name = p.policyname);
  if unknown is not null then
    raise exception 'Nothing was changed. These access rules are not in this migration''s list: %.', unknown;
  end if;

  for item in select * from workspace_rules order by table_name, policy_name loop
   begin
    select p.cmd, p.roles::text as roles, p.qual, p.with_check into current_rule
    from pg_policies p
    where 'public.' || p.tablename = item.table_name and p.schemaname = 'public' and p.policyname = item.policy_name;
    if current_rule.cmd is null then
      raise exception 'Nothing was changed. The access rule % on % is missing.', item.policy_name, item.table_name;
    end if;
    if current_rule.cmd <> item.command or current_rule.roles <> item.roles then
      raise exception 'Nothing was changed. The access rule % on % is for % %, not % % as expected.',
        item.policy_name, item.table_name, current_rule.cmd, current_rule.roles, item.command, item.roles;
    end if;
    -- The database's own form of the target text, then of the text it must start from:
    -- set it, read it back, and undo (the block ends with an error that is caught).
    begin
      execute format('alter policy %I on %s', item.policy_name, item.table_name)
        || case when item.new_using is not null then ' using (' || (case when undo then item.old_using else item.new_using end) || ')' else '' end
        || case when item.new_check is not null then ' with check (' || (case when undo then item.old_check else item.new_check end) || ')' else '' end;
      select p.qual, p.with_check into probe_using, probe_check
      from pg_policies p
      where p.schemaname = 'public' and 'public.' || p.tablename = item.table_name and p.policyname = item.policy_name;
      to_using := probe_using;
      to_check := probe_check;
      raise exception 'probe' using errcode = 'PRB01';
    exception when sqlstate 'PRB01' then
      null;
    end;
    begin
      execute format('alter policy %I on %s', item.policy_name, item.table_name)
        || case when item.old_using is not null then ' using (' || (case when undo then item.new_using else item.old_using end) || ')' else '' end
        || case when item.old_check is not null then ' with check (' || (case when undo then item.new_check else item.old_check end) || ')' else '' end;
      select p.qual, p.with_check into probe_using, probe_check
      from pg_policies p
      where p.schemaname = 'public' and 'public.' || p.tablename = item.table_name and p.policyname = item.policy_name;
      from_using := probe_using;
      from_check := probe_check;
      raise exception 'probe' using errcode = 'PRB01';
    exception when sqlstate 'PRB01' then
      null;
    end;
    -- Already in its target form: nothing to do.
    continue when current_rule.qual is not distinct from to_using and current_rule.with_check is not distinct from to_check;
    if current_rule.qual is distinct from from_using or current_rule.with_check is distinct from from_check then
      raise exception 'Nothing was changed. The access rule % on % is not what this migration expects: USING (%) WITH CHECK (%).',
        item.policy_name, item.table_name, coalesce(current_rule.qual, '-'), coalesce(current_rule.with_check, '-');
    end if;
    execute format('alter policy %I on %s', item.policy_name, item.table_name)
      || case when item.new_using is not null then ' using (' || (case when undo then item.old_using else item.new_using end) || ')' else '' end
      || case when item.new_check is not null then ' with check (' || (case when undo then item.old_check else item.new_check end) || ')' else '' end;
    changed := changed + 1;
   exception when others then
    if sqlerrm like 'Nothing was changed.%' then
      raise;
    end if;
    raise exception 'Nothing was changed. The access rule % on % could not be set: %', item.policy_name, item.table_name, sqlerrm;
   end;
  end loop;

  execute case when undo then guard_before else guard_after end;
  revoke all on function public.workspace_row_guard() from public, anon, authenticated;
  grant execute on function public.workspace_row_guard() to service_role;

  raise notice '%: % access rules changed.', case when undo then 'Undone' else 'Access rules check the workspace' end, changed;
end
$rules$;
