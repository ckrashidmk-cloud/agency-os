-- Admin-only workspace values, starting with the agency's bank details.
--
-- Workspace settings (an agency_records row) are readable by every active staff
-- member, so bank details cannot be stored there. They live in this separate
-- table, which has one row and its own rules: only active admins can read,
-- create or change it. Staff, customers and signed-out visitors get nothing.
-- The shared agency_records rules are not changed.

create table if not exists public.agency_private_settings (
  id boolean primary key default true check (id),
  -- { account_name, bank_name, account_number, ifsc, branch }
  bank_india jsonb not null default '{}'::jsonb
    check (jsonb_typeof(bank_india) = 'object' and pg_column_size(bank_india) < 4096),
  -- { account_name, bank_name, account_number, iban, swift, branch }
  bank_uae jsonb not null default '{}'::jsonb
    check (jsonb_typeof(bank_uae) = 'object' and pg_column_size(bank_uae) < 4096),
  updated_by uuid references public.agency_profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.agency_private_settings enable row level security;

revoke all on public.agency_private_settings from public, anon, authenticated;
grant select, insert, update on public.agency_private_settings to authenticated;

drop policy if exists agency_private_settings_admin_read on public.agency_private_settings;
create policy agency_private_settings_admin_read
  on public.agency_private_settings for select to authenticated
  using (public.is_active_agency_staff() and public.is_agency_admin());

drop policy if exists agency_private_settings_admin_insert on public.agency_private_settings;
create policy agency_private_settings_admin_insert
  on public.agency_private_settings for insert to authenticated
  with check (public.is_active_agency_staff() and public.is_agency_admin());

drop policy if exists agency_private_settings_admin_update on public.agency_private_settings;
create policy agency_private_settings_admin_update
  on public.agency_private_settings for update to authenticated
  using (public.is_active_agency_staff() and public.is_agency_admin())
  with check (public.is_active_agency_staff() and public.is_agency_admin());

-- No delete rule: the row is cleared by saving empty values, never removed.

create or replace function public.touch_agency_private_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

revoke all on function public.touch_agency_private_settings() from public, anon, authenticated;

drop trigger if exists agency_private_settings_touch on public.agency_private_settings;
create trigger agency_private_settings_touch
  before insert or update on public.agency_private_settings
  for each row execute function public.touch_agency_private_settings();
