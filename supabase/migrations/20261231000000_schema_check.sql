-- Startup check: lets an administrator's browser ask which database objects the app needs but are missing.
-- Read-only. Returns only names the caller already sent. Safe to run more than once.
create or replace function public.agency_missing_schema(expected text[])
returns text[]
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  missing text[];
begin
  if not coalesce(public.is_agency_admin(), false) then
    raise exception 'Only an administrator can check the database.' using errcode = '42501';
  end if;
  if coalesce(cardinality(expected), 0) > 200 then
    raise exception 'Too many items to check.' using errcode = '22023';
  end if;

  select coalesce(array_agg(item order by position), '{}'::text[])
  into missing
  from unnest(coalesce(expected, '{}'::text[])) with ordinality as wanted(item, position)
  where case split_part(item, ':', 1)
    when 'table' then not exists (
      select 1 from pg_class c
      where c.relnamespace = 'public'::regnamespace
        and c.relkind in ('r', 'p')
        and c.relname = split_part(item, ':', 2))
    when 'column' then not exists (
      select 1 from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      where c.relnamespace = 'public'::regnamespace
        and c.relkind in ('r', 'p')
        and c.relname = split_part(split_part(item, ':', 2), '.', 1)
        and a.attname = split_part(split_part(item, ':', 2), '.', 2)
        and a.attnum > 0
        and not a.attisdropped)
    when 'function' then not exists (
      select 1 from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname = split_part(item, ':', 2))
    when 'trigger' then not exists (
      select 1 from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace
        and not t.tgisinternal
        and t.tgenabled <> 'D'
        and t.tgname = split_part(item, ':', 2))
    else true
  end;

  return missing;
end;
$$;

revoke all on function public.agency_missing_schema(text[]) from public, anon;
grant execute on function public.agency_missing_schema(text[]) to authenticated;
