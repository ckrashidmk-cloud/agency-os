-- Fix: proposal numbers past 999.
--
-- 20270102000000_proposal_numbers.sql padded with lpad(value, 3, '0'). lpad also
-- CUTS text longer than 3 characters, so number 1000 became "100", the same as an
-- earlier proposal. This pads to at least 3 digits and never shortens:
-- 7 -> PRO-2026-007, 1000 -> PRO-2026-1000.
--
--   * Only next_proposal_number() is replaced. The counter table, the unique index
--     and every policy are unchanged. Existing numbers are not touched.
--   * Earlier numbers are still read back with the same pattern (any number of
--     digits), so the counter continues after PRO-2026-999 or PRO-2026-1000.
--
-- Requires 20270102000000_proposal_numbers.sql.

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
  digits text;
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

  -- At least 3 digits, never cut: lpad shortens longer text, so pad only short ones.
  digits := next_value::text;
  if length(digits) < 3 then
    digits := lpad(digits, 3, '0');
  end if;

  return 'PRO-' || target_year::text || '-' || digits;
end;
$$;

revoke all on function public.next_proposal_number(integer) from public, anon;
grant execute on function public.next_proposal_number(integer) to authenticated;
