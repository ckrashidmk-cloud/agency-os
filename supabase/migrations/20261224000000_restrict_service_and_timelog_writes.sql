-- Restrict writes to Service and TimeLog records in agency_records.
--
--   * Service: only admins create or update (everyone can still read the catalog).
--   * TimeLog: staff create and update only their own (payload.user_id = their id),
--     and cannot move a log to someone else. Admins keep full access.
--   * Reads and deletes are unchanged (delete is already admin-only).
--   * Customer policies (agency_records_customer_*) are not touched.
--
-- Requires 20261223000000_restrict_financial_records.sql: each policy below is
-- that migration's definition with only the Service/TimeLog rules added
-- (marked "New in this migration").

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
      -- New in this migration: staff log time only for themselves.
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        -- New in this migration.
        'Service', 'TimeLog'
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
      -- New in this migration: staff edit only their own time logs.
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        -- New in this migration.
        'Service', 'TimeLog'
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
      -- New in this migration: the edited log must still belong to them.
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        -- New in this migration.
        'Service', 'TimeLog'
      )
    )
  );
