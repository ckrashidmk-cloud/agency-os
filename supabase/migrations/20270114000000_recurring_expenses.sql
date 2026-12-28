-- Recurring expenses: bills you pay again and again (rent, software, internet).
--
-- A RecurringExpense record (admins only) holds what is paid, to whom, how much
-- and how often. It is a plan, never money spent: Financials, Reports and Net
-- Profit count only Expense records. When an admin marks a period paid, ONE
-- normal Expense is made (or an existing one linked) with
--   recurring_expense_id  the RecurringExpense it pays
--   recurring_period      the due date it pays, "yyyy-MM-dd"
--
-- This migration:
--   1. Restates the latest read, insert and update rules (from
--      20270112000000_leads.sql) without losing anything, and adds
--      'RecurringExpense' to each admin-only list. Staff see and change nothing.
--      Delete is already admin-only (agency_records_admin_delete; the only other
--      delete rule is for post media). Customer rules list the types customers may
--      reach, and RecurringExpense is not one of them.
--   2. Refuses a second Expense for the same recurring expense and period, even
--      from two tabs at the same moment (a unique index).
--   3. Checks recurring expenses: never the Payroll category (salaries come only
--      from Payroll), allowed repeat, status and amount values. An Expense from
--      Payroll can never be linked to a recurring expense.

-- ---------------------------------------------------------------------------
-- 1. Access rules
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
      -- Staff read their own payslips once approved; never drafts (from 20270110000000).
      or (
        entity = 'Payslip'
        and payload ->> 'user_id' = auth.uid()::text
        and payload ->> 'status' in ('approved', 'part_paid', 'paid')
      )
      -- Leads they own or help on; values of leads they own; activity of leads they can see (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or (entity = 'LeadActivity' and public.can_see_lead(payload ->> 'lead_id'))
      or entity not in (
        'User', 'Task', 'Project', 'Client',
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- New in this migration: admins only.
        'RecurringExpense'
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
      -- Staff add leads they own, values of leads they own, and activity on leads they can see (from 20270112000000).
      or (entity = 'Lead' and payload ->> 'owner_id' = auth.uid()::text)
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or (
        entity = 'LeadActivity'
        and payload ->> 'by' = auth.uid()::text
        and public.can_see_lead(payload ->> 'lead_id')
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'Project',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- New in this migration: admins only.
        'RecurringExpense'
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
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- New in this migration: admins only.
        'RecurringExpense'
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
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- New in this migration: admins only.
        'RecurringExpense'
      )
    )
  );


-- ---------------------------------------------------------------------------
-- 2. One paid expense per recurring expense and period
-- ---------------------------------------------------------------------------

create unique index if not exists agency_records_unique_recurring_expense_period
  on public.agency_records ((payload ->> 'recurring_expense_id'), (payload ->> 'recurring_period'))
  where entity = 'Expense' and nullif(payload ->> 'recurring_expense_id', '') is not null;

-- ---------------------------------------------------------------------------
-- 3. Rules for recurring expenses and the expenses that pay them
-- ---------------------------------------------------------------------------

create or replace function public.enforce_recurring_expense_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  link text := nullif(new.payload ->> 'recurring_expense_id', '');
  amount_text text := nullif(new.payload ->> 'amount', '');
begin
  if new.entity = 'RecurringExpense' then
    if coalesce(new.payload ->> 'category', '') = 'payroll' then
      raise exception 'Salaries come from Payroll. Choose another category for a recurring expense.' using errcode = '23514';
    end if;
    if coalesce(new.payload ->> 'repeat', '') not in ('monthly', 'every_2_months', 'quarterly', 'every_6_months', 'yearly') then
      raise exception 'Choose how often this expense repeats.' using errcode = '23514';
    end if;
    if coalesce(new.payload ->> 'status', '') not in ('active', 'paused', 'stopped') then
      raise exception 'A recurring expense is active, paused or stopped.' using errcode = '23514';
    end if;
    if coalesce(new.payload ->> 'amount_type', '') not in ('fixed', 'estimate') then
      raise exception 'Choose a fixed amount or an amount that changes.' using errcode = '23514';
    end if;
    if amount_text is null or amount_text !~ '^[0-9]+(\.[0-9]+)?$' then
      raise exception 'Enter an amount of 0 or more.' using errcode = '23514';
    end if;
    if coalesce(new.payload ->> 'first_due_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'Enter the first due date.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.entity = 'Expense' and link is not null then
    if coalesce(new.payload ->> 'recurring_period', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'A paid recurring expense needs the due date it pays.' using errcode = '23514';
    end if;
    if coalesce(new.payload ->> 'category', '') = 'payroll'
      or nullif(new.payload ->> 'payslip_id', '') is not null
      or nullif(new.payload ->> 'advance_id', '') is not null
      or nullif(new.payload ->> 'statutory_type', '') is not null then
      raise exception 'Salary and Payroll expenses cannot be linked to a recurring expense.' using errcode = '23514';
    end if;
    -- Checked only when the link is new, so an expense whose recurring expense
    -- was deleted later can still be edited.
    if (tg_op = 'INSERT' or old.payload ->> 'recurring_expense_id' is distinct from link)
      and not exists (select 1 from public.agency_records where entity = 'RecurringExpense' and record_id = link) then
      raise exception 'That recurring expense no longer exists.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_recurring_expense_rules() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_recurring_expense_rules on public.agency_records;
create trigger agency_records_enforce_recurring_expense_rules
before insert or update on public.agency_records
for each row
execute function public.enforce_recurring_expense_rules();
