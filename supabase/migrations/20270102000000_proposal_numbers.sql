-- Proposal numbers: PRO-2026-001, PRO-2026-002, … never repeated.
--
--   * agency_number_sequences keeps one counter per kind and year. A number is
--     taken by moving the counter on in one locked step, so two admins saving at
--     once get different numbers, and a deleted proposal's number is never reused.
--   * next_proposal_number() returns the next number. Admins only.
--   * A unique index refuses two proposals with the same number, however made.
--   * Unchanged: every policy on agency_records. Proposals stay admin-only.
--     Existing proposals are not touched; one without a number gets one the next
--     time an admin saves it.
--
-- Requires 20261223000000_restrict_financial_records.sql.

create table if not exists public.agency_number_sequences (
  kind text not null,
  year integer not null,
  last_value integer not null default 0 check (last_value >= 0),
  updated_at timestamptz not null default now(),
  primary key (kind, year)
);

alter table public.agency_number_sequences enable row level security;
-- No policies: only the function below (security definer) reads or writes it.
revoke all on table public.agency_number_sequences from public, anon, authenticated;

create or replace function public.next_proposal_number(for_year integer default null)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  target_year integer := coalesce(for_year, extract(year from now())::integer);
  highest_existing integer;
  next_value integer;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can number proposals.' using errcode = '42501';
  end if;
  if target_year < 2000 or target_year > 2100 then
    raise exception 'Choose a year between 2000 and 2100.' using errcode = '22023';
  end if;

  -- Start after any number already used this year (for example one typed in by hand).
  select coalesce(max(substring(payload ->> 'proposal_number' from '^PRO-\d{4}-(\d+)$')::integer), 0)
  into highest_existing
  from public.agency_records
  where entity = 'Proposal'
    and payload ->> 'proposal_number' like 'PRO-' || target_year::text || '-%';

  insert into public.agency_number_sequences as seq (kind, year, last_value)
  values ('proposal', target_year, highest_existing + 1)
  on conflict (kind, year) do update
    set last_value = greatest(seq.last_value, highest_existing) + 1,
        updated_at = now()
  returning last_value into next_value;

  return 'PRO-' || target_year::text || '-' || lpad(next_value::text, 3, '0');
end;
$$;

revoke all on function public.next_proposal_number(integer) from public, anon;
grant execute on function public.next_proposal_number(integer) to authenticated;

-- One proposal per number. Templates and older proposals have no number and are not limited.
create unique index if not exists agency_records_unique_proposal_number
  on public.agency_records ((payload ->> 'proposal_number'))
  where entity = 'Proposal' and nullif(payload ->> 'proposal_number', '') is not null;
