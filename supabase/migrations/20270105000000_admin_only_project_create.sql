-- Only admins can create projects.
--
-- Staff could insert a Project record, but the read rule shows staff only the
-- projects they are assigned to, so the app's create (insert, then read the row
-- back) failed with a row-level security error. Project creation is now
-- admin-only, and the app hides New Project for staff. Staff still see and work
-- on the projects they are assigned to; reading and updating are unchanged.
--
-- This recreates agency_records_insert_member exactly as
-- 20261225000000_content_post_rules.sql left it, with 'Project' added to the
-- record types only admins may create. It creates no tables, columns, functions
-- or triggers, so it adds nothing to REQUIRED_SCHEMA.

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
        -- New in this migration.
        'Project'
      )
    )
  );
