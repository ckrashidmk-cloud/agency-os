-- Per-client currency for projects.
--
--   * A new project without a currency gets its client's currency, or the
--     workspace default, or INR. This runs for everyone, so a project made by
--     staff stores its client's currency even though staff cannot set currency.
--   * When staff create a project, the currency is always the one worked out here;
--     any value they send is replaced. Staff still cannot change it afterwards.
--   * Staff also cannot set or change a project's exchange_rate, base_amount or
--     base_currency (the budget in the workspace currency). Admins set those.
--   * Unchanged: every policy, and the existing rules of
--     enforce_client_project_staff_limits. Clients are not touched. Existing
--     projects are not rewritten: one without a currency keeps using the
--     workspace currency.
--
-- Requires 20261228000000_client_project_staff_limits.sql.

-- The currency a new record for this client should use. Security definer so the
-- trigger can read the client and workspace settings even when the person saving
-- cannot see them. Returns only a currency code.
create or replace function public.default_currency_for_client(target_client_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select nullif(trim(c.payload ->> 'currency'), '')
      from public.agency_records c
      where c.entity = 'Client' and c.record_id = target_client_id
      limit 1
    ),
    (
      select nullif(trim(s.payload ->> 'default_currency'), '')
      from public.agency_records s
      where s.entity = 'WorkspaceSettings'
      order by s.created_at
      limit 1
    ),
    'INR'
  );
$$;

revoke all on function public.default_currency_for_client(text) from public, anon;
grant execute on function public.default_currency_for_client(text) to authenticated;

create or replace function public.enforce_client_project_staff_limits()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  money_fields text[];
  field text;
  is_limited_staff boolean;
begin
  if new.entity not in ('Client', 'Project')
    and (tg_op = 'INSERT' or old.entity not in ('Client', 'Project'))
  then
    return new;
  end if;

  -- Admins, server-side jobs and customers (whose portal sync writes no money fields)
  -- are not limited.
  is_limited_staff := auth.uid() is not null
    and not public.is_agency_admin()
    and public.is_active_agency_staff();

  -- New project: store the client's currency. Staff always get the worked-out value.
  if tg_op = 'INSERT' and new.entity = 'Project'
    and (is_limited_staff or nullif(trim(new.payload ->> 'currency'), '') is null)
  then
    new.payload := jsonb_set(
      new.payload,
      '{currency}',
      to_jsonb(public.default_currency_for_client(new.payload ->> 'client_id'))
    );
  end if;

  if not is_limited_staff then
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

  money_fields := case
    when new.entity = 'Client' then array['budget_amount', 'budget_type', 'currency']
    -- On a new project the currency was set above, not by the person saving.
    when tg_op = 'INSERT' then array['budget', 'budget_amount', 'budget_type', 'exchange_rate', 'base_amount', 'base_currency']
    else array['budget', 'budget_amount', 'budget_type', 'currency', 'exchange_rate', 'base_amount', 'base_currency']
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

-- The trigger itself is unchanged (it already fires on every row).
drop trigger if exists agency_records_enforce_client_project_staff_limits on public.agency_records;
create trigger agency_records_enforce_client_project_staff_limits
before insert or update on public.agency_records
for each row
execute function public.enforce_client_project_staff_limits();

revoke all on function public.enforce_client_project_staff_limits() from public, anon, authenticated;
