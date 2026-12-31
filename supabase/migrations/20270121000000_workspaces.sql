-- Workspaces, steps 1 and 2 of docs/workspaces-plan.md: the tables and the helpers.
-- Nothing in the app uses them yet, and no existing rule, function, trigger or page
-- changes, apart from the backup's two lists (backup_tables, backup_left_out).
--
-- Step 1: tables
--   * workspaces: one row per agency. Workspace 1 (today's agency) has the fixed id
--     00000000-0000-0000-0000-000000000001. Its name, time zone and currency are read
--     from today's WorkspaceSettings record (the oldest one, as the app reads it); no
--     agency name is written here. Status: pending_approval (signed up, waiting for the
--     platform owner), trial, active, read_only (unpaid: may read, not save; enforced
--     from step 7), suspended, closed.
--   * workspace_members: one row per person per workspace, with that workspace's role
--     (admin, user = staff, customer), status (pending, active, inactive) and, for a
--     customer, the client record. Same rules as agency_profiles has today.
--   * platform_owners, platform_audit: empty. The platform owner is added by hand with
--     supabase/manual/add-platform-owner.sql (no email address is in any migration).
--   * Until step 6, agency_profiles stays the source of truth for workspace 1: every
--     insert, change or removal there updates workspace 1's membership in the same
--     transaction (trigger agency_profiles_sync_workspace_one). Other workspaces' rows
--     are never touched by it.
--   * Row level security on all four. Signed-in people read their own memberships and,
--     of the workspaces they have a membership in, only id, name and slug: never the
--     plan, trial end, status or other settings (billing is not for staff or customers).
--     Nobody writes from the browser: only the database's own functions and
--     service_role do.
--
-- Step 2: helpers (security definer; they read workspace_members for the signed-in
-- person only, never a value the browser sends about who they are)
--   * is_workspace_member(ws), is_workspace_staff(ws), is_workspace_admin(ws),
--     is_workspace_customer(ws), workspace_manager_of(ws, person), my_workspaces().
--   * True only when ALL of these hold, else false (never null):
--       - signed in, with the same sign-in checks as is_active_agency_member today
--         (verified email when it is required; Google or email login switched on);
--       - a membership row in ws for auth.uid() with status 'active' (pending or
--         inactive = false; no row = false);
--       - the right role: member any role; staff 'admin' or 'user'; admin 'admin';
--         customer 'customer' with a client record;
--       - the workspace's status opens it:
--           trial, active, read_only -> yes (read_only still reads and downloads; the
--                                        "no saving" part comes with workspace_writable
--                                        in a later step)
--           pending_approval, suspended, closed -> no (every helper is false)
--   * workspace_manager_of(ws, person): the caller passes is_workspace_staff(ws), the
--     person has a membership row in ws (any status: as today, a manager still counts
--     for someone who has left), and the person's User record names the caller as
--     reporting manager. Until step 3 gives records a workspace, every record belongs to
--     workspace 1, so this is false in any other workspace.
--   * my_workspaces(): every workspace the person has a membership row in (any status),
--     with their role and membership status, and can_open (= what is_workspace_member
--     says). workspace_status is filled in only for an active admin of that workspace
--     (active admin membership and a sign-in that passes), whatever the workspace's own
--     status, so an admin can see why it is suspended or waiting; for everyone else it
--     is null. The picker uses it later.
--
-- Safe to run twice: every statement is "if not exists", "or replace", "on conflict" or
-- preceded by "drop … if exists".

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  status text not null default 'pending_approval'
    check (status in ('pending_approval', 'trial', 'active', 'read_only', 'suspended', 'closed')),
  plan text not null default '',
  trial_ends_at timestamptz,
  time_zone text not null default 'Asia/Kolkata',
  financial_year_start_month integer not null default 4 check (financial_year_start_month between 1 and 12),
  default_currency text not null default 'INR' check (default_currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'user' check (role in ('admin', 'user', 'customer')),
  status text not null default 'pending' check (status in ('active', 'inactive', 'pending')),
  client_record_id text,
  customer_owner boolean not null default false,
  joined_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id),
  constraint workspace_members_customer_link_check check (
    (role = 'customer' and client_record_id is not null)
    or (role <> 'customer' and client_record_id is null and not customer_owner)
  )
);

create index if not exists workspace_members_user on public.workspace_members (user_id);

create table if not exists public.platform_owners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now(),
  note text not null default ''
);

create table if not exists public.platform_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,
  action text not null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists platform_audit_created_at on public.platform_audit (created_at desc);

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.platform_owners enable row level security;
alter table public.platform_audit enable row level security;

-- Reading: own memberships, and the workspaces they are in. No write policies at all.
drop policy if exists workspace_members_read_own on public.workspace_members;
create policy workspace_members_read_own
  on public.workspace_members for select to authenticated
  using (user_id = auth.uid());

drop policy if exists workspaces_read_own on public.workspaces;
create policy workspaces_read_own
  on public.workspaces for select to authenticated
  using (exists (select 1 from public.workspace_members m where m.workspace_id = workspaces.id and m.user_id = auth.uid()));

revoke all on public.workspaces from public, anon, authenticated;
revoke all on public.workspace_members from public, anon, authenticated;
revoke all on public.platform_owners from public, anon, authenticated;
revoke all on public.platform_audit from public, anon, authenticated;
-- Only these columns, never plan, trial_ends_at, status or the settings. "revoke all"
-- above also removes any earlier whole-table or column grant, so a second run (or a
-- database where an earlier draft granted the whole table) ends with exactly these.
grant select (id, name, slug) on public.workspaces to authenticated;
grant select on public.workspace_members to authenticated;
grant all on public.workspaces to service_role;
grant all on public.workspace_members to service_role;
grant all on public.platform_owners to service_role;
grant all on public.platform_audit to service_role;

-- ---------------------------------------------------------------------------
-- 2. Workspace 1 and its members, copied from today's data
-- ---------------------------------------------------------------------------

-- The fixed id of workspace 1 (today's agency).
create or replace function public.workspace_one_id()
returns uuid
language sql
immutable
set search_path = public
as $$
  select '00000000-0000-0000-0000-000000000001'::uuid
$$;

revoke all on function public.workspace_one_id() from public, anon;
grant execute on function public.workspace_one_id() to authenticated, service_role;

-- Workspace 1, named from today's settings. A second run changes nothing.
do $workspace_one$
declare
  settings jsonb;
  ws_name text;
  ws_slug text;
begin
  select r.payload into settings
  from public.agency_records r
  where r.entity = 'WorkspaceSettings'
  order by r.created_at, r.record_id
  limit 1;

  ws_name := coalesce(
    nullif(btrim(settings ->> 'workspace_name'), ''),
    nullif(btrim(settings ->> 'legal_name'), ''),
    nullif(btrim((select organization_name from public.agency_email_settings where id = true)), ''),
    'Workspace 1');
  ws_slug := coalesce(nullif(btrim(regexp_replace(lower(ws_name), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'workspace-1');

  insert into public.workspaces (id, name, slug, status, time_zone, default_currency)
  values (
    public.workspace_one_id(),
    ws_name,
    ws_slug,
    'active',
    coalesce(nullif(btrim(settings ->> 'timezone'), ''), 'Asia/Kolkata'),
    case when coalesce(settings ->> 'default_currency', '') ~ '^[A-Z]{3}$' then settings ->> 'default_currency' else 'INR' end)
  on conflict (id) do nothing;
end
$workspace_one$;

-- Makes workspace 1's membership of one person match their agency_profiles row (or
-- removes it when the row is gone).
create or replace function public.sync_workspace_one_member(person uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  profile public.agency_profiles;
begin
  select * into profile from public.agency_profiles where id = person;
  if profile.id is null then
    delete from public.workspace_members where workspace_id = public.workspace_one_id() and user_id = person;
    return;
  end if;
  insert into public.workspace_members (workspace_id, user_id, role, status, client_record_id, customer_owner, joined_at, updated_at)
  values (public.workspace_one_id(), profile.id, profile.role, profile.status, profile.client_record_id, profile.customer_owner, profile.created_at, now())
  on conflict (workspace_id, user_id) do update
    set role = excluded.role,
        status = excluded.status,
        client_record_id = excluded.client_record_id,
        customer_owner = excluded.customer_owner,
        joined_at = excluded.joined_at,
        updated_at = now()
    where (workspace_members.role, workspace_members.status, workspace_members.client_record_id, workspace_members.customer_owner, workspace_members.joined_at)
      is distinct from (excluded.role, excluded.status, excluded.client_record_id, excluded.customer_owner, excluded.joined_at);
end;
$$;

revoke all on function public.sync_workspace_one_member(uuid) from public, anon, authenticated;
grant execute on function public.sync_workspace_one_member(uuid) to service_role;

-- Workspace 1's whole membership from agency_profiles: the copy below, and the restore
-- script after a restore. Returns how many people it covers.
create or replace function public.sync_workspace_one_members()
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  person uuid;
  covered integer := 0;
begin
  for person in
    select id from public.agency_profiles
    union
    select user_id from public.workspace_members where workspace_id = public.workspace_one_id()
  loop
    perform public.sync_workspace_one_member(person);
    covered := covered + 1;
  end loop;
  return covered;
end;
$$;

revoke all on function public.sync_workspace_one_members() from public, anon, authenticated;
grant execute on function public.sync_workspace_one_members() to service_role;

create or replace function public.agency_profiles_sync_workspace_one()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.sync_workspace_one_member(old.id);
    return old;
  end if;
  if tg_op = 'UPDATE' and old.id <> new.id then
    perform public.sync_workspace_one_member(old.id);
  end if;
  perform public.sync_workspace_one_member(new.id);
  return new;
end;
$$;

revoke all on function public.agency_profiles_sync_workspace_one() from public, anon, authenticated;
grant execute on function public.agency_profiles_sync_workspace_one() to service_role;

drop trigger if exists agency_profiles_sync_workspace_one on public.agency_profiles;
create trigger agency_profiles_sync_workspace_one
  after insert or update or delete on public.agency_profiles
  for each row execute function public.agency_profiles_sync_workspace_one();

select public.sync_workspace_one_members();

-- ---------------------------------------------------------------------------
-- 3. Helpers (step 2). Unused by the app for now.
-- ---------------------------------------------------------------------------

-- The sign-in checks of is_active_agency_member, without its agency_profiles part:
-- verified email when required, and the sign-in method switched on.
create or replace function public.workspace_sign_in_ok()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce((
    select (
        not coalesce((select s.email_verification_required from public.auth_security_settings s where s.id = true), true)
        or u.email_confirmed_at is not null
      )
      and case coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '')
        when 'google' then coalesce((select s.google_login_enabled from public.auth_security_settings s where s.id = true), true)
        when 'email' then coalesce((select s.email_password_enabled from public.auth_security_settings s where s.id = true), true)
        else false
      end
    from auth.users u
    where u.id = auth.uid()
  ), false);
$$;

revoke all on function public.workspace_sign_in_ok() from public, anon, authenticated;
grant execute on function public.workspace_sign_in_ok() to service_role;

-- The signed-in person's role in ws when their membership is active, the workspace is
-- open (trial, active, read_only) and their sign-in passes; else null.
create or replace function public.workspace_role(ws uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select m.role
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.workspace_id = ws
    and m.user_id = auth.uid()
    and m.status = 'active'
    and w.status in ('trial', 'active', 'read_only')
    and (m.role <> 'customer' or m.client_record_id is not null)
    and public.workspace_sign_in_ok();
$$;

revoke all on function public.workspace_role(uuid) from public, anon, authenticated;
grant execute on function public.workspace_role(uuid) to service_role;

create or replace function public.is_workspace_member(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.workspace_role(ws) is not null;
$$;

create or replace function public.is_workspace_staff(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.workspace_role(ws) in ('admin', 'user'), false);
$$;

create or replace function public.is_workspace_admin(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.workspace_role(ws) = 'admin', false);
$$;

create or replace function public.is_workspace_customer(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.workspace_role(ws) = 'customer', false);
$$;

-- Is the signed-in person the reporting manager of `person` in ws? Until step 3 every
-- record is workspace 1's, so in any other workspace the answer is false.
create or replace function public.workspace_manager_of(ws uuid, person uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_workspace_staff(ws)
    and ws = public.workspace_one_id()
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = ws and m.user_id = person)
    and exists (
      select 1 from public.agency_records r
      where r.entity = 'User'
        and r.record_id = person::text
        and r.payload ->> 'reporting_manager_id' = auth.uid()::text);
$$;

-- Every workspace the signed-in person has a membership in, for the picker.
create or replace function public.my_workspaces()
returns table (
  workspace_id uuid,
  name text,
  slug text,
  workspace_status text,
  role text,
  member_status text,
  can_open boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select w.id, w.name, w.slug,
    case when m.role = 'admin' and m.status = 'active' and public.workspace_sign_in_ok() then w.status end,
    m.role, m.status, public.is_workspace_member(w.id)
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid()
  order by w.name, w.id;
$$;

revoke all on function public.is_workspace_member(uuid) from public, anon;
revoke all on function public.is_workspace_staff(uuid) from public, anon;
revoke all on function public.is_workspace_admin(uuid) from public, anon;
revoke all on function public.is_workspace_customer(uuid) from public, anon;
revoke all on function public.workspace_manager_of(uuid, uuid) from public, anon;
revoke all on function public.my_workspaces() from public, anon;
grant execute on function public.is_workspace_member(uuid) to authenticated, service_role;
grant execute on function public.is_workspace_staff(uuid) to authenticated, service_role;
grant execute on function public.is_workspace_admin(uuid) to authenticated, service_role;
grant execute on function public.is_workspace_customer(uuid) to authenticated, service_role;
grant execute on function public.workspace_manager_of(uuid, uuid) to authenticated, service_role;
grant execute on function public.my_workspaces() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The backup's lists (20270120000000_backups.sql), with the new tables
-- ---------------------------------------------------------------------------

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
    ('stripe_webhook_events', 'id'),
    ('workspaces', 'id::text'),
    ('workspace_members', 'workspace_id::text || chr(31) || user_id::text')
$$;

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
    ('backup_runs', 'The backup history itself. A restore leaves it as it is.'),
    ('platform_owners', 'The platform''s owners: not an agency''s data. A restore leaves it as it is.'),
    ('platform_audit', 'The platform''s own log: not an agency''s data. A restore leaves it as it is.')
$$;

revoke all on function public.backup_tables() from public, anon, authenticated;
grant execute on function public.backup_tables() to service_role;
revoke all on function public.backup_left_out() from public, anon, authenticated;
grant execute on function public.backup_left_out() to service_role;
