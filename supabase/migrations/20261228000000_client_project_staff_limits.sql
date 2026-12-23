-- Staff limits on clients and projects.
--
--   * Only admins create clients.
--   * Staff cannot change a project's client.
--   * Staff cannot set or change money fields: budget_amount, budget_type and
--     currency on clients, budget on projects. A new project made by staff starts
--     with no budget; an admin sets it.
--   * Unchanged: every policy. Admins and server-side jobs are not limited, and
--     customers are not touched: the portal's profile sync (address, contact and
--     phone) runs as the customer, who is not staff, and writes no money fields.
--
-- Requires 20261227000000_approval_log_task_media_rules.sql.

-- Are two stored values the same, treating missing, null and "" as empty and
-- 5000, "5000" and "5000.00" as one number? Stops a form re-sending an unchanged
-- value in another format from looking like an edit.
create or replace function public.same_record_value(a jsonb, b jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when nullif(a #>> '{}', '') is null and nullif(b #>> '{}', '') is null then true
    when (a #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' and (b #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$'
      then trim(a #>> '{}')::numeric = trim(b #>> '{}')::numeric
    else (a #>> '{}') is not distinct from (b #>> '{}')
  end;
$$;

create or replace function public.enforce_client_project_staff_limits()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  money_fields text[];
  field text;
begin
  if new.entity not in ('Client', 'Project')
    and (tg_op = 'INSERT' or old.entity not in ('Client', 'Project'))
  then
    return new;
  end if;

  -- Admins, server-side jobs and customers (whose portal sync writes no money fields)
  -- are not limited.
  if auth.uid() is null or public.is_agency_admin() or not public.is_active_agency_staff() then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.entity is distinct from old.entity then
    raise exception 'Only an administrator can change the record type of a client or project.' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and new.entity = 'Client' then
    raise exception 'Only an administrator can add clients.' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and new.entity = 'Project'
    and not public.same_record_value(new.payload -> 'client_id', old.payload -> 'client_id')
  then
    raise exception 'Only an administrator can change a project''s client.' using errcode = '42501';
  end if;

  money_fields := case new.entity
    when 'Client' then array['budget_amount', 'budget_type', 'currency']
    else array['budget', 'budget_amount', 'budget_type', 'currency']
  end;
  foreach field in array money_fields loop
    if not public.same_record_value(
      new.payload -> field,
      case when tg_op = 'UPDATE' then old.payload -> field end
    ) then
      raise exception 'Only an administrator can set budgets and currency.' using errcode = '42501';
    end if;
  end loop;

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_client_project_staff_limits on public.agency_records;
-- Fires on every row so a record cannot escape the rule by changing its entity.
create trigger agency_records_enforce_client_project_staff_limits
before insert or update on public.agency_records
for each row
execute function public.enforce_client_project_staff_limits();

revoke all on function public.enforce_client_project_staff_limits() from public, anon, authenticated;
