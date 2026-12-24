-- Recurring invoices and default service rates.
--
-- 1. Two new record types only admins can read, create or change:
--      RecurringInvoice  a schedule that makes draft invoices
--      ServiceRate       a service's default rate (the unit stays on the Service)
--    Any record type not named in these rules is readable by staff, so both
--    are added to the admin-only lists. The read and update rules are restated
--    exactly as 20261225000000_content_post_rules.sql left them, and the insert
--    rule as 20270105000000_admin_only_project_create.sql left it, with only
--    'RecurringInvoice' and 'ServiceRate' added. Deleting was already admin-only.
--
-- 2. One draft per schedule and period. A second Invoice with the same
--    recurring_id and recurring_period is refused, even when two tabs save at
--    the same moment (they wait on the same lock).
--
-- Changes no records. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Admin-only record types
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
      or entity not in (
        'User', 'Task', 'Project', 'Client',
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget',
        -- New in this migration.
        'RecurringInvoice', 'ServiceRate'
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
        -- New in this migration.
        'RecurringInvoice', 'ServiceRate'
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
        -- New in this migration.
        'RecurringInvoice', 'ServiceRate'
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
        -- New in this migration.
        'RecurringInvoice', 'ServiceRate'
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. One draft per schedule and period
-- ---------------------------------------------------------------------------

create or replace function public.enforce_recurring_invoice_period()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  schedule text := nullif(new.payload ->> 'recurring_id', '');
  period text := nullif(new.payload ->> 'recurring_period', '');
begin
  if new.entity <> 'Invoice' or schedule is null or period is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
    and old.payload ->> 'recurring_id' is not distinct from schedule
    and old.payload ->> 'recurring_period' is not distinct from period then
    return new;
  end if;
  -- Two saves for the same period wait here, one after the other.
  perform pg_advisory_xact_lock(hashtextextended('recurring-invoice:' || schedule || ':' || period, 0));
  if exists (
    select 1 from public.agency_records
    where entity = 'Invoice'
      and record_id <> new.record_id
      and payload ->> 'recurring_id' = schedule
      and payload ->> 'recurring_period' = period
  ) then
    raise exception 'A draft for this recurring invoice and period already exists.' using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_recurring_invoice_period() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_recurring_period on public.agency_records;
create trigger agency_records_enforce_recurring_period
before insert or update on public.agency_records
for each row
execute function public.enforce_recurring_invoice_period();
