-- Workspaces, step 6 of docs/workspaces-plan.md: the old role checks read workspace 1's
-- membership. Requires 20270121000000_workspaces.sql (workspace_members, kept in step
-- with agency_profiles by agency_profiles_sync_workspace_one).
--
-- Changed (same name, same arguments, same answers for every person and status):
--   is_active_agency_member(), is_agency_admin(), is_active_agency_staff(),
--   is_active_agency_customer(), current_portal_client_id(),
--   is_active_portal_client_owner(client)
-- These are the role checks of section 3.4 that read agency_profiles for a role or status.
-- The others there (is_agency_manager_of, can_read_record, ...) call these, so they follow.
-- Each now reads the person's role, status and client from workspace 1's membership, and
-- also requires that membership to match their agency_profiles row exactly (role, status,
-- client, owner). If the two ever differ, every check says no: access is refused, never
-- granted. agency_profiles is still where roles are edited until a later step; the
-- trigger from step 1 copies each change to the membership in the same save, so a
-- change of role, a deactivation or a removal counts at once.
-- The sign-in checks are exactly as before (verified email when required; Google or
-- email login switched on). current_portal_client_id() keeps having none, as before.
--
-- Not changed: every access rule (step 7) and every other function (step 8). Functions
-- that read agency_profiles to choose whom to notify or to show a name are listed in
-- docs/workspaces-plan.md, 7.5.
--
-- Workspace 1's own status: these checks do not look at it, as today. So changing
-- workspace 1 to suspended or closed would change nothing in the app now; from step 7
-- the access rules check it, and everyone in workspace 1, admins too, would be shut out.
-- To stop that happening by accident, workspace 1 can no longer be set to anything but
-- active or trial (and cannot be removed) unless the same transaction first says so:
--   select set_config('agency.workspace_one_status', '<the new status>', true);
--
-- One owner per client, per workspace, in workspace_members too
-- (workspace_members_one_customer_owner_per_client). The rule on agency_profiles stays
-- while roles are edited there. The step-1 copy now clears old owners before it sets new
-- ones, so a restore can never trip the new rule halfway.
--
-- Safety: lock_timeout 5s; run as one script it is all or nothing; safe to run twice.

select set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------------
-- 1. One owner per client in workspace_members
-- ---------------------------------------------------------------------------

do $owners$
declare
  doubled text;
begin
  select string_agg(workspace_id::text || ' ' || client_record_id, ', ') into doubled
  from (
    select workspace_id, client_record_id from public.workspace_members
    where role = 'customer' and customer_owner
    group by 1, 2 having count(*) > 1
  ) d;
  if doubled is not null then
    raise exception 'Nothing was changed. These clients have more than one owner in workspace_members: %. Make one of them not the owner, then run this again.', doubled;
  end if;
end
$owners$;

create unique index if not exists workspace_members_one_customer_owner_per_client
  on public.workspace_members (workspace_id, client_record_id)
  where role = 'customer' and customer_owner;

-- The step-1 copy, now in an order that never has two owners at once: people who are
-- gone first, then everyone who is not an owner, then the owners.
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
    select q.id from (
      select m.user_id as id, 0 as pass
      from public.workspace_members m
      where m.workspace_id = public.workspace_one_id()
        and not exists (select 1 from public.agency_profiles p where p.id = m.user_id)
      union all
      select p.id, case when p.customer_owner then 2 else 1 end
      from public.agency_profiles p
    ) q
    order by q.pass, q.id
  loop
    perform public.sync_workspace_one_member(person);
    covered := covered + 1;
  end loop;
  return covered;
end;
$$;

revoke all on function public.sync_workspace_one_members() from public, anon, authenticated;
grant execute on function public.sync_workspace_one_members() to service_role;

-- ---------------------------------------------------------------------------
-- 2. The role checks
-- ---------------------------------------------------------------------------

-- True when the signed-in person's agency_profiles row and their workspace 1 membership
-- say exactly the same (role, status, client, owner). False when either is missing.
create or replace function public.workspace_one_profile_matches()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.agency_profiles p
    join public.workspace_members m
      on m.workspace_id = public.workspace_one_id() and m.user_id = p.id
    where p.id = auth.uid()
      and m.role = p.role
      and m.status = p.status
      and m.client_record_id is not distinct from p.client_record_id
      and m.customer_owner = p.customer_owner
  );
$$;

revoke all on function public.workspace_one_profile_matches() from public, anon, authenticated;
grant execute on function public.workspace_one_profile_matches() to service_role;

create or replace function public.is_active_agency_member()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.workspace_one_profile_matches()
    and exists (
      select 1
      from public.workspace_members m
      join auth.users u on u.id = m.user_id
      where m.workspace_id = public.workspace_one_id()
        and m.user_id = auth.uid()
        and m.status = 'active'
        and (
          not coalesce((
            select s.email_verification_required
            from public.auth_security_settings s
            where s.id = true
          ), true)
          or u.email_confirmed_at is not null
        )
        and case coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '')
          when 'google' then coalesce((
            select s.google_login_enabled
            from public.auth_security_settings s
            where s.id = true
          ), true)
          when 'email' then coalesce((
            select s.email_password_enabled
            from public.auth_security_settings s
            where s.id = true
          ), true)
          else false
        end
    );
$$;

create or replace function public.is_agency_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_active_agency_member()
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.workspace_one_id()
        and m.user_id = auth.uid() and m.status = 'active' and m.role = 'admin'
    );
$$;

create or replace function public.is_active_agency_staff()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_active_agency_member()
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.workspace_one_id()
        and m.user_id = auth.uid() and m.status = 'active' and m.role in ('admin', 'user')
    );
$$;

create or replace function public.is_active_agency_customer()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_active_agency_member()
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.workspace_one_id()
        and m.user_id = auth.uid() and m.status = 'active' and m.role = 'customer'
        and m.client_record_id is not null
    );
$$;

create or replace function public.current_portal_client_id()
returns text
language sql
stable
security definer
set search_path = public, auth
as $$
  select m.client_record_id
  from public.workspace_members m
  where m.workspace_id = public.workspace_one_id()
    and m.user_id = auth.uid()
    and m.status = 'active'
    and m.role = 'customer'
    and public.workspace_one_profile_matches();
$$;

create or replace function public.is_active_portal_client_owner(target_client_id text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_active_agency_customer()
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.workspace_one_id()
        and m.user_id = auth.uid()
        and m.client_record_id = target_client_id
        and m.customer_owner
    );
$$;

-- The same rights as before: the two oldest were open to everyone (no grant was ever
-- taken away); the four from the customer portal to signed-in people only.
grant execute on function public.is_active_agency_member() to anon, authenticated, service_role;
grant execute on function public.is_agency_admin() to anon, authenticated, service_role;
revoke all on function public.is_active_agency_staff() from public, anon;
revoke all on function public.is_active_agency_customer() from public, anon;
revoke all on function public.current_portal_client_id() from public, anon;
revoke all on function public.is_active_portal_client_owner(text) from public, anon;
grant execute on function public.is_active_agency_staff() to authenticated, service_role;
grant execute on function public.is_active_agency_customer() to authenticated, service_role;
grant execute on function public.current_portal_client_id() to authenticated, service_role;
grant execute on function public.is_active_portal_client_owner(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Workspace 1 cannot shut its own people out by accident
-- ---------------------------------------------------------------------------

create or replace function public.protect_workspace_one()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.id = public.workspace_one_id() then
      raise exception 'Workspace 1 cannot be removed.' using errcode = '42501';
    end if;
    return old;
  end if;
  if new.id = public.workspace_one_id()
     and new.status is distinct from old.status
     and new.status not in ('active', 'trial')
     and coalesce(current_setting('agency.workspace_one_status', true), '') <> new.status then
    raise exception 'Workspace 1 was not set to "%": that would shut out everyone in it, admins too, once the access rules check the workspace.', new.status
      using errcode = '42501',
            hint = format('If this is meant, run select set_config(''agency.workspace_one_status'', %L, true); in the same transaction first.', new.status);
  end if;
  return new;
end;
$$;

revoke all on function public.protect_workspace_one() from public, anon, authenticated;
grant execute on function public.protect_workspace_one() to service_role;

drop trigger if exists workspaces_protect_workspace_one on public.workspaces;
create trigger workspaces_protect_workspace_one
  before update of status or delete on public.workspaces
  for each row execute function public.protect_workspace_one();
