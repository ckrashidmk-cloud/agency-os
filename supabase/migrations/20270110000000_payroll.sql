-- Payroll.
--
-- 1. Four new record types only admins can read, create, change or delete:
--      PayrollPerson   a team member with no app login, and their pay setup
--      PayrollRun      one month's payroll
--      Payslip         one person's pay for one month
--      SalaryAdvance   an advance given to someone
--    Any record type not named in these rules is readable by staff, so all four
--    are added to the admin-only lists. Staff may read their own payslips once
--    approved, part paid or paid; never drafts, nor anyone else's. The read,
--    insert and update rules are restated exactly as
--    20270109000000_recurring_and_service_rates.sql left them, with only these
--    additions. Deleting was already admin-only. Customers are not active agency
--    staff, so they read none of these.
--
-- 2. Pay fields on a User record (salary, rates, currency, joining date,
--    payment method) can be changed only by an admin. Until now staff could
--    change their own record, including their own salary.
--
-- 3. Payslips: one per person per month, even when two saves happen at once;
--    a paid payslip changes only with a new correction reason; only drafts can
--    be deleted.
--
-- 4. Payslip numbers PS/2026-27/0001 from the locked counter used for receipts,
--    never repeated.
--
-- Changes no records. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Admin-only record types, and staff's own payslips
-- ---------------------------------------------------------------------------

drop policy if exists agency_records_read_active_members on public.agency_records;
create policy agency_records_read_active_members
  on public.agency_records for select to authenticated
  using (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (entity = 'User' and record_id = auth.uid()::text)
      or (
        entity = 'Task'
        and (
          public.is_agency_team_task_assignment(payload ->> 'assigned_to')
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity = 'Project'
        and public.is_agency_resource_assigned('Project', record_id, auth.uid())
      )
      or (
        entity = 'Client'
        and public.is_agency_resource_assigned('Client', record_id, auth.uid())
      )
      -- Staff assigned to one of the client's posts (from 20261225000000).
      or (
        entity = 'Client'
        and public.is_agency_post_client_assignee(record_id)
      )
      or (
        entity = 'IncentiveTarget'
        and payload ->> 'user_id' = auth.uid()::text
      )
      -- New: staff read their own payslips once approved; never drafts.
      or (
        entity = 'Payslip'
        and payload ->> 'user_id' = auth.uid()::text
        and payload ->> 'status' in ('approved', 'part_paid', 'paid')
      )
      or entity not in (
        'User', 'Task', 'Project', 'Client',
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget',
        'RecurringInvoice', 'ServiceRate',
        -- New in this migration.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance'
      )
    )
  );

drop policy if exists agency_records_insert_member on public.agency_records;
create policy agency_records_insert_member
  on public.agency_records for insert to authenticated
  with check (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
        and (
          nullif(payload ->> 'reviewer_id', '') is null
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'Project',
        'RecurringInvoice', 'ServiceRate',
        -- New in this migration.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance'
      )
    )
  );

drop policy if exists agency_records_update_member on public.agency_records;
create policy agency_records_update_member
  on public.agency_records for update to authenticated
  using (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (entity = 'User' and record_id = auth.uid()::text)
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
      )
      or (
        entity in ('Client', 'Project')
        and public.is_agency_resource_assigned(entity, record_id, auth.uid())
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- New in this migration.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance'
      )
    )
  )
  with check (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (
        entity = 'User'
        and record_id = auth.uid()::text
        and payload ->> 'role' = (select role from public.agency_profiles where id = auth.uid())
      )
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
        and (
          nullif(payload ->> 'reviewer_id', '') is null
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity in ('Client', 'Project')
        and public.is_agency_resource_assigned(entity, record_id, auth.uid())
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- New in this migration.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance'
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Only admins change pay fields on User records
-- ---------------------------------------------------------------------------

create or replace function public.enforce_user_pay_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  field text;
begin
  if new.entity <> 'User' or public.is_agency_admin() then
    return new;
  end if;
  foreach field in array array[
    'monthly_salary', 'hourly_rate', 'rate_per_hour', 'hourly_rate_override', 'monthly_expense_buffer',
    'total_working_hours', 'currency', 'joining_date', 'payment_method'
  ] loop
    if (new.payload -> field) is distinct from (old.payload -> field) then
      raise exception 'Only an administrator can change pay details.' using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.enforce_user_pay_fields() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_user_pay_fields on public.agency_records;
create trigger agency_records_enforce_user_pay_fields
before update on public.agency_records
for each row
when (old.entity = 'User')
execute function public.enforce_user_pay_fields();

-- ---------------------------------------------------------------------------
-- 3. Payslip rules
-- ---------------------------------------------------------------------------

create or replace function public.enforce_payslip_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  person text := nullif(new.payload ->> 'person_key', '');
  month text := nullif(new.payload ->> 'month', '');
  reason text := nullif(btrim(coalesce(new.payload ->> 'correction_reason', '')), '');
begin
  if new.entity <> 'Payslip' then
    return new;
  end if;
  if person is null or month is null or month !~ '^[0-9]{4}-[0-9]{2}$' then
    raise exception 'A payslip needs a person and a month.' using errcode = '22023';
  end if;

  -- A paid payslip is locked: it changes only with a new correction reason.
  if tg_op = 'UPDATE' and old.payload ->> 'status' = 'paid' and new.payload is distinct from old.payload then
    if reason is null or reason is not distinct from nullif(btrim(coalesce(old.payload ->> 'correction_reason', '')), '') then
      raise exception 'This payslip is paid and locked. Give a reason for the correction.' using errcode = '42501';
    end if;
  end if;

  if tg_op = 'UPDATE'
    and old.payload ->> 'person_key' is not distinct from person
    and old.payload ->> 'month' is not distinct from month then
    return new;
  end if;
  -- Two saves for the same person and month wait here, one after the other.
  perform pg_advisory_xact_lock(hashtextextended('payslip:' || person || ':' || month, 0));
  if exists (
    select 1 from public.agency_records
    where entity = 'Payslip'
      and record_id <> new.record_id
      and payload ->> 'person_key' = person
      and payload ->> 'month' = month
  ) then
    raise exception 'This person already has a payslip for this month.' using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_payslip_rules() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_payslip_rules on public.agency_records;
create trigger agency_records_enforce_payslip_rules
before insert or update on public.agency_records
for each row
when (new.entity = 'Payslip')
execute function public.enforce_payslip_rules();

create or replace function public.prevent_deleting_issued_payslip()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.entity = 'Payslip' and coalesce(old.payload ->> 'status', 'draft') <> 'draft' then
    raise exception 'Only draft payslips can be deleted.' using errcode = '42501';
  end if;
  return old;
end;
$$;

revoke all on function public.prevent_deleting_issued_payslip() from public, anon, authenticated;

drop trigger if exists agency_records_prevent_deleting_issued_payslip on public.agency_records;
create trigger agency_records_prevent_deleting_issued_payslip
before delete on public.agency_records
for each row
when (old.entity = 'Payslip')
execute function public.prevent_deleting_issued_payslip();

-- ---------------------------------------------------------------------------
-- 4. Payslip numbers
-- ---------------------------------------------------------------------------

create or replace function public.next_payslip_number(
  prefix text default 'PS',
  pay_month date default null
)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  target_date date := coalesce(pay_month, (now() at time zone 'Asia/Kolkata')::date);
  fy_start integer;
  stem text;
  highest_existing integer;
  next_value integer;
  digits text;
  result text;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can number payslips.' using errcode = '42501';
  end if;
  if prefix is null or prefix !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'The payslip prefix must be 1 to 3 capital letters or digits.' using errcode = '22023';
  end if;
  if target_date < date '2000-04-01' or target_date > date '2100-03-31' then
    raise exception 'Choose a month between 2000 and 2100.' using errcode = '22023';
  end if;

  fy_start := case when extract(month from target_date) >= 4
    then extract(year from target_date)::integer
    else extract(year from target_date)::integer - 1 end;
  stem := prefix || '/' || fy_start::text || '-' || lpad(((fy_start + 1) % 100)::text, 2, '0') || '/';

  select coalesce(max(substring(payload ->> 'payslip_number' from '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/([0-9]+)$')::integer), 0)
  into highest_existing
  from public.agency_records
  where entity = 'Payslip'
    and left(payload ->> 'payslip_number', length(stem)) = stem;

  insert into public.agency_number_sequences as seq (kind, year, last_value)
  values ('payslip:' || prefix, fy_start, highest_existing + 1)
  on conflict (kind, year) do update
    set last_value = greatest(seq.last_value, highest_existing) + 1,
        updated_at = now()
  returning last_value into next_value;

  digits := case when length(next_value::text) < 4 then lpad(next_value::text, 4, '0') else next_value::text end;
  result := stem || digits;
  if length(result) > 16 then
    raise exception 'Payslip numbers can have at most 16 characters, and % is longer. Use a shorter prefix in Settings.', result
      using errcode = '22023';
  end if;
  return result;
end;
$$;

revoke all on function public.next_payslip_number(text, date) from public, anon;
grant execute on function public.next_payslip_number(text, date) to authenticated;

create unique index if not exists agency_records_unique_payslip_number
  on public.agency_records ((payload ->> 'payslip_number'))
  where entity = 'Payslip'
    and (payload ->> 'payslip_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$';
