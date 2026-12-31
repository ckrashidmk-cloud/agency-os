-- Speed: every access rule runs its role checks once per query, not once per row.
-- Requires 20270125000000_workspace_roles.sql (run together with it and with
-- 20270124000000_workspace_keys.sql).
--
-- In all 52 access rules (38 on tables in public, 14 on storage.objects), every call of
-- a function that takes no value from the row is written as (select …):
--   is_agency_admin(), is_active_agency_staff(), is_active_agency_customer(),
--   is_active_agency_member(), current_portal_client_id(), auth.uid()
-- Postgres then works each one out once for the whole query. Measured on the live
-- database after step 6: about 1 ms per row before; reading 966 records went from
-- 965 ms to 2 ms. The answers are the same: these functions give one answer for the
-- whole query (the signed-in person, not the row).
-- Nothing else changes: same rule names, tables, roles, commands (read, add, change,
-- delete) and logic. Functions that take a value from the row (can_read_record(entity,
-- record_id), is_active_portal_client_owner(client_record_id), storage.foldername(name),
-- …) are left as they are. One rule has no such call and is only checked:
-- agency_customer_invitations_owner_read.
--
-- How it checks before it changes anything:
--   * Each rule's current text and its new text are written out below, in full. Nothing
--     is worked out by replacing text while it runs.
--   * For each rule, the database's copy must be exactly the text below (compared after
--     the database itself has rewritten both in its own standard form, so spacing or a
--     newer Postgres's way of printing cannot make it stop by mistake), with the same
--     command and roles. If one is not, or if there is an access rule in public or on
--     storage.objects that is not in the list, it stops and changes nothing, naming it.
--   * A rule already in its new form is left as it is, so a second run changes nothing.
--
-- Storage rules: earlier migrations (20270111000000_private_files.sql) created the rules
-- on storage.objects from the SQL Editor, so it may change them. If a project refuses
-- ("must be owner of table objects"), the whole migration stops and changes nothing.
--
-- Safety: lock_timeout 5s (stops cleanly when the live app is busy); everything is one
-- statement (done completely or not at all); safe to run twice.
--
-- From now on every new access rule must call no-argument role checks as (select …)
-- (AGENTS.md, rule 7). Step 7 follows this.

do $speed$
declare
  item record;
  current_rule record;
  unknown text;
  probe_using text;
  probe_check text;
  old_using text;
  old_check text;
  new_using text;
  new_check text;
  changed integer := 0;
begin
  perform set_config('lock_timeout', '5s', true);
  -- Names in the rules are read as the migrations wrote them (public first).
  perform set_config('search_path', 'public', true);

  drop table if exists pg_temp.policy_speed_rules;
  create temp table policy_speed_rules (
    table_name text not null,
    policy_name text not null,
    command text not null,
    roles text not null,
    old_using text,
    old_check text,
    new_using text,
    new_check text
  ) on commit drop;

  insert into policy_speed_rules values
      ('public.agency_customer_invitations', 'agency_customer_invitations_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.agency_customer_invitations', 'agency_customer_invitations_owner_read', 'SELECT', '{authenticated}', $q$is_active_portal_client_owner(client_record_id)$q$, null, $q$is_active_portal_client_owner(client_record_id)$q$, null),
      ('public.agency_email_activity', 'agency_email_activity_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.agency_private_settings', 'agency_private_settings_admin_insert', 'INSERT', '{authenticated}', null, $q$(is_active_agency_staff() AND is_agency_admin())$q$, null, $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$),
      ('public.agency_private_settings', 'agency_private_settings_admin_read', 'SELECT', '{authenticated}', $q$(is_active_agency_staff() AND is_agency_admin())$q$, null, $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$, null),
      ('public.agency_private_settings', 'agency_private_settings_admin_update', 'UPDATE', '{authenticated}', $q$(is_active_agency_staff() AND is_agency_admin())$q$, $q$(is_active_agency_staff() AND is_agency_admin())$q$, $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$, $q$((select is_active_agency_staff()) AND (select is_agency_admin()))$q$),
      ('public.agency_profiles', 'agency_profiles_admin_update', 'UPDATE', '{authenticated}', $q$is_agency_admin()$q$, $q$is_agency_admin()$q$, $q$(select is_agency_admin())$q$, $q$(select is_agency_admin())$q$),
      ('public.agency_profiles', 'agency_profiles_read_self_or_admin', 'SELECT', '{authenticated}', $q$((id = auth.uid()) OR (is_active_agency_staff() AND (is_agency_admin() OR is_agency_manager_of(id))))$q$, null, $q$((id = (select auth.uid())) OR ((select is_active_agency_staff()) AND ((select is_agency_admin()) OR is_agency_manager_of(id))))$q$, null),
      ('public.agency_records', 'agency_records_admin_delete', 'DELETE', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.agency_records', 'agency_records_customer_insert', 'INSERT', '{authenticated}', null, $q$(is_active_agency_customer() AND (((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id()) AND (COALESCE((payload ->> 'status'::text), 'draft'::text) = 'draft'::text)) OR ((entity = 'ClientProfileChangeRequest'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id()) AND (COALESCE((payload ->> 'status'::text), 'pending'::text) = 'pending'::text))))$q$, null, $q$((select is_active_agency_customer()) AND (((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND (COALESCE((payload ->> 'status'::text), 'draft'::text) = 'draft'::text)) OR ((entity = 'ClientProfileChangeRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND (COALESCE((payload ->> 'status'::text), 'pending'::text) = 'pending'::text))))$q$),
      ('public.agency_records', 'agency_records_customer_read', 'SELECT', '{authenticated}', $q$(is_active_agency_customer() AND (((entity = ANY (ARRAY['ClientPortalProfile'::text, 'JobRequest'::text, 'JobWorkItem'::text, 'JobDelivery'::text, 'JobHoursSummary'::text, 'ClientProfileChangeRequest'::text, 'PortalService'::text, 'PortalPost'::text, 'RequestComment'::text])) AND ((payload ->> 'client_id'::text) = current_portal_client_id())) OR (entity = 'PortalService'::text)))$q$, null, $q$((select is_active_agency_customer()) AND (((entity = ANY (ARRAY['ClientPortalProfile'::text, 'JobRequest'::text, 'JobWorkItem'::text, 'JobDelivery'::text, 'JobHoursSummary'::text, 'ClientProfileChangeRequest'::text, 'PortalService'::text, 'PortalPost'::text, 'RequestComment'::text])) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR (entity = 'PortalService'::text)))$q$, null),
      ('public.agency_records', 'agency_records_customer_update', 'UPDATE', '{authenticated}', $q$(is_active_agency_customer() AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id())) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id()) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$, $q$(is_active_agency_customer() AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id())) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = current_portal_client_id()) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$, $q$((select is_active_agency_customer()) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$, $q$((select is_active_agency_customer()) AND (((entity = 'ClientPortalProfile'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id()))) OR ((entity = 'JobRequest'::text) AND ((payload ->> 'client_id'::text) = (select current_portal_client_id())) AND ((payload ->> 'status'::text) = ANY (ARRAY['draft'::text, 'submitted'::text])))))$q$),
      ('public.agency_records', 'agency_records_insert_member', 'INSERT', '{authenticated}', null, $q$(is_active_agency_staff() AND (is_agency_admin() OR ((entity = 'Task'::text) AND is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = (auth.uid())::text)) OR ((entity = 'Lead'::text) AND ((payload ->> 'owner_id'::text) = (auth.uid())::text)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = (auth.uid())::text)) OR ((entity = 'LeadActivity'::text) AND ((payload ->> 'by'::text) = (auth.uid())::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'Project'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$, null, $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'Task'::text) AND is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND ((payload ->> 'by'::text) = ((select auth.uid()))::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'Project'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$),
      ('public.agency_records', 'agency_records_read_active_members', 'SELECT', '{authenticated}', $q$(is_active_agency_staff() AND (is_agency_admin() OR ((entity = 'User'::text) AND (record_id = (auth.uid())::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'Project'::text) AND is_agency_resource_assigned('Project'::text, record_id, auth.uid())) OR ((entity = 'Client'::text) AND is_agency_resource_assigned('Client'::text, record_id, auth.uid())) OR ((entity = 'Client'::text) AND is_agency_post_client_assignee(record_id)) OR ((entity = 'IncentiveTarget'::text) AND ((payload ->> 'user_id'::text) = (auth.uid())::text)) OR ((entity = 'Payslip'::text) AND ((payload ->> 'user_id'::text) = (auth.uid())::text) AND ((payload ->> 'status'::text) = ANY (ARRAY['approved'::text, 'part_paid'::text, 'paid'::text]))) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = (auth.uid())::text)) OR ((entity = 'LeadActivity'::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'Task'::text, 'Project'::text, 'Client'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'StaffSettings'::text, 'IncentiveTarget'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text]))))$q$, null, $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)))) OR ((entity = 'Project'::text) AND is_agency_resource_assigned('Project'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND is_agency_resource_assigned('Client'::text, record_id, (select auth.uid()))) OR ((entity = 'Client'::text) AND is_agency_post_client_assignee(record_id)) OR ((entity = 'IncentiveTarget'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Payslip'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text) AND ((payload ->> 'status'::text) = ANY (ARRAY['approved'::text, 'part_paid'::text, 'paid'::text]))) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'LeadActivity'::text) AND can_see_lead((payload ->> 'lead_id'::text))) OR (entity <> ALL (ARRAY['User'::text, 'Task'::text, 'Project'::text, 'Client'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'StaffSettings'::text, 'IncentiveTarget'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text]))))$q$, null),
      ('public.agency_records', 'agency_records_staff_delete_own_post_media', 'DELETE', '{authenticated}', $q$(is_active_agency_staff() AND (entity = 'MediaAsset'::text) AND can_delete_post_media((payload ->> 'post_id'::text)))$q$, null, $q$((select is_active_agency_staff()) AND (entity = 'MediaAsset'::text) AND can_delete_post_media((payload ->> 'post_id'::text)))$q$, null),
      ('public.agency_records', 'agency_records_update_member', 'UPDATE', '{authenticated}', $q$(is_active_agency_staff() AND (is_agency_admin() OR ((entity = 'User'::text) AND (record_id = (auth.uid())::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR ((payload ->> 'reviewer_id'::text) = (auth.uid())::text))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, auth.uid())) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = (auth.uid())::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = (auth.uid())::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$, $q$(is_active_agency_staff() AND (is_agency_admin() OR ((entity = 'User'::text) AND (record_id = (auth.uid())::text) AND ((payload ->> 'role'::text) = ( SELECT agency_profiles.role
   FROM agency_profiles
  WHERE (agency_profiles.id = auth.uid())))) OR ((entity = 'Task'::text) AND ((is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)) OR task_reviewer_unchanged(record_id, (payload ->> 'reviewer_id'::text)))) OR (((payload ->> 'reviewer_id'::text) = (auth.uid())::text) AND task_reviewer_unchanged(record_id, (auth.uid())::text)))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, auth.uid())) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = (auth.uid())::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = (auth.uid())::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$, $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text)) OR ((entity = 'Task'::text) AND (is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) OR ((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$, $q$((select is_active_agency_staff()) AND ((select is_agency_admin()) OR ((entity = 'User'::text) AND (record_id = ((select auth.uid()))::text) AND ((payload ->> 'role'::text) = ( SELECT agency_profiles.role
   FROM agency_profiles
  WHERE (agency_profiles.id = (select auth.uid()))))) OR ((entity = 'Task'::text) AND ((is_agency_team_task_assignment((payload ->> 'assigned_to'::text)) AND ((NULLIF((payload ->> 'reviewer_id'::text), ''::text) IS NULL) OR is_agency_team_task_assignment((payload ->> 'reviewer_id'::text)) OR task_reviewer_unchanged(record_id, (payload ->> 'reviewer_id'::text)))) OR (((payload ->> 'reviewer_id'::text) = ((select auth.uid()))::text) AND task_reviewer_unchanged(record_id, ((select auth.uid()))::text)))) OR ((entity = ANY (ARRAY['Client'::text, 'Project'::text])) AND is_agency_resource_assigned(entity, record_id, (select auth.uid()))) OR ((entity = 'TimeLog'::text) AND ((payload ->> 'user_id'::text) = ((select auth.uid()))::text)) OR ((entity = 'Lead'::text) AND is_lead_member(payload)) OR ((entity = 'LeadValue'::text) AND ((payload ->> 'owner_id'::text) = ((select auth.uid()))::text)) OR (entity <> ALL (ARRAY['User'::text, 'StaffSettings'::text, 'WorkspaceSettings'::text, 'Workflow'::text, 'WorkflowStage'::text, 'Task'::text, 'Client'::text, 'Project'::text, 'Invoice'::text, 'Expense'::text, 'Income'::text, 'Proposal'::text, 'IncentiveTarget'::text, 'Service'::text, 'TimeLog'::text, 'MonthlyPlan'::text, 'Campaign'::text, 'RecurringInvoice'::text, 'ServiceRate'::text, 'PayrollPerson'::text, 'PayrollRun'::text, 'Payslip'::text, 'SalaryAdvance'::text, 'Lead'::text, 'LeadValue'::text, 'LeadActivity'::text, 'RecurringExpense'::text, 'RequestIntake'::text, 'RequestComment'::text]))))$q$),
      ('public.agency_remote_work_profiles', 'agency_remote_work_profiles_read_self_or_admin', 'SELECT', '{authenticated}', $q$(is_active_agency_staff() AND ((staff_id = auth.uid()) OR is_agency_admin()))$q$, null, $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$, null),
      ('public.agency_remote_work_profiles', 'agency_remote_work_profiles_update_self', 'UPDATE', '{authenticated}', $q$(is_active_agency_staff() AND (staff_id = auth.uid()))$q$, $q$(is_active_agency_staff() AND (staff_id = auth.uid()))$q$, $q$((select is_active_agency_staff()) AND (staff_id = (select auth.uid())))$q$, $q$((select is_active_agency_staff()) AND (staff_id = (select auth.uid())))$q$),
      ('public.agency_remote_work_settings', 'agency_remote_work_settings_admin_update', 'UPDATE', '{authenticated}', $q$is_agency_admin()$q$, $q$is_agency_admin()$q$, $q$(select is_agency_admin())$q$, $q$(select is_agency_admin())$q$),
      ('public.agency_remote_work_settings', 'agency_remote_work_settings_read_member', 'SELECT', '{authenticated}', $q$is_active_agency_staff()$q$, null, $q$(select is_active_agency_staff())$q$, null),
      ('public.agency_staff_availability', 'agency_staff_availability_read_authorized', 'SELECT', '{authenticated}', $q$(is_active_agency_staff() AND ((staff_id = auth.uid()) OR is_agency_admin() OR is_agency_manager_of(staff_id)))$q$, null, $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin()) OR is_agency_manager_of(staff_id)))$q$, null),
      ('public.agency_staff_availability', 'agency_staff_availability_update_self_or_admin', 'UPDATE', '{authenticated}', $q$(is_active_agency_staff() AND ((staff_id = auth.uid()) OR is_agency_admin()))$q$, $q$(is_active_agency_staff() AND ((staff_id = auth.uid()) OR is_agency_admin()))$q$, $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$, $q$((select is_active_agency_staff()) AND ((staff_id = (select auth.uid())) OR (select is_agency_admin())))$q$),
      ('public.auth_security_audit', 'auth_security_audit_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.auth_security_audit', 'auth_security_audit_read_own', 'SELECT', '{authenticated}', $q$(is_active_agency_member() AND ((actor_id = auth.uid()) OR (target_user_id = auth.uid()) OR is_agency_admin()))$q$, null, $q$((select is_active_agency_member()) AND ((actor_id = (select auth.uid())) OR (target_user_id = (select auth.uid())) OR (select is_agency_admin())))$q$, null),
      ('public.auth_security_settings', 'auth_security_settings_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.backup_runs', 'backup_runs_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.client_request_links', 'client_request_links_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.notification_settings', 'notification_settings_insert_own', 'INSERT', '{authenticated}', null, $q$(user_id = auth.uid())$q$, null, $q$(user_id = (select auth.uid()))$q$),
      ('public.notification_settings', 'notification_settings_read_own', 'SELECT', '{authenticated}', $q$(user_id = auth.uid())$q$, null, $q$(user_id = (select auth.uid()))$q$, null),
      ('public.notification_settings', 'notification_settings_update_own', 'UPDATE', '{authenticated}', $q$(user_id = auth.uid())$q$, $q$(user_id = auth.uid())$q$, $q$(user_id = (select auth.uid()))$q$, $q$(user_id = (select auth.uid()))$q$),
      ('public.notifications', 'notifications_mark_own', 'UPDATE', '{authenticated}', $q$(recipient_id = auth.uid())$q$, $q$(recipient_id = auth.uid())$q$, $q$(recipient_id = (select auth.uid()))$q$, $q$(recipient_id = (select auth.uid()))$q$),
      ('public.notifications', 'notifications_read_own', 'SELECT', '{authenticated}', $q$(recipient_id = auth.uid())$q$, null, $q$(recipient_id = (select auth.uid()))$q$, null),
      ('public.staff_invitations', 'staff_invitations_admin_read', 'SELECT', '{authenticated}', $q$is_agency_admin()$q$, null, $q$(select is_agency_admin())$q$, null),
      ('public.task_stage_events', 'task_stage_events_read', 'SELECT', '{authenticated}', $q$(is_active_agency_staff() AND (EXISTS ( SELECT 1
   FROM agency_records task
  WHERE ((task.entity = 'Task'::text) AND (task.record_id = task_stage_events.task_id)))))$q$, null, $q$((select is_active_agency_staff()) AND (EXISTS ( SELECT 1
   FROM agency_records task
  WHERE ((task.entity = 'Task'::text) AND (task.record_id = task_stage_events.task_id)))))$q$, null),
      ('public.user_account_profiles', 'user_account_profiles_read_self_or_admin', 'SELECT', '{authenticated}', $q$(is_active_agency_member() AND ((user_id = auth.uid()) OR is_agency_admin()))$q$, null, $q$((select is_active_agency_member()) AND ((user_id = (select auth.uid())) OR (select is_agency_admin())))$q$, null),
      ('public.user_account_profiles', 'user_account_profiles_update_self', 'UPDATE', '{authenticated}', $q$((user_id = auth.uid()) AND is_active_agency_member())$q$, $q$((user_id = auth.uid()) AND is_active_agency_member())$q$, $q$((user_id = (select auth.uid())) AND (select is_active_agency_member()))$q$, $q$((user_id = (select auth.uid())) AND (select is_active_agency_member()))$q$),
      ('public.workspace_members', 'workspace_members_read_own', 'SELECT', '{authenticated}', $q$(user_id = auth.uid())$q$, null, $q$(user_id = (select auth.uid()))$q$, null),
      ('public.workspaces', 'workspaces_read_own', 'SELECT', '{authenticated}', $q$(EXISTS ( SELECT 1
   FROM workspace_members m
  WHERE ((m.workspace_id = workspaces.id) AND (m.user_id = auth.uid()))))$q$, null, $q$(EXISTS ( SELECT 1
   FROM workspace_members m
  WHERE ((m.workspace_id = workspaces.id) AND (m.user_id = (select auth.uid())))))$q$, null),
      ('storage.objects', 'agency_assets_admin_read', 'SELECT', '{authenticated}', $q$((bucket_id = 'agency-assets'::text) AND is_agency_admin())$q$, null, $q$((bucket_id = 'agency-assets'::text) AND (select is_agency_admin()))$q$, null),
      ('storage.objects', 'agency_assets_member_upload', 'INSERT', '{authenticated}', null, $q$((bucket_id = 'agency-assets'::text) AND is_active_agency_staff() AND ((storage.foldername(name))[1] = (auth.uid())::text))$q$, null, $q$((bucket_id = 'agency-assets'::text) AND (select is_active_agency_staff()) AND ((storage.foldername(name))[1] = ((select auth.uid()))::text))$q$),
      ('storage.objects', 'agency_assets_owner_delete', 'DELETE', '{authenticated}', $q$((bucket_id = 'agency-assets'::text) AND is_active_agency_staff() AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_agency_admin()))$q$, null, $q$((bucket_id = 'agency-assets'::text) AND (select is_active_agency_staff()) AND (((storage.foldername(name))[1] = ((select auth.uid()))::text) OR (select is_agency_admin())))$q$, null),
      ('storage.objects', 'agency_assets_owner_update', 'UPDATE', '{authenticated}', $q$((bucket_id = 'agency-assets'::text) AND is_active_agency_staff() AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_agency_admin()))$q$, $q$((bucket_id = 'agency-assets'::text) AND is_active_agency_staff() AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_agency_admin()))$q$, $q$((bucket_id = 'agency-assets'::text) AND (select is_active_agency_staff()) AND (((storage.foldername(name))[1] = ((select auth.uid()))::text) OR (select is_agency_admin())))$q$, $q$((bucket_id = 'agency-assets'::text) AND (select is_active_agency_staff()) AND (((storage.foldername(name))[1] = ((select auth.uid()))::text) OR (select is_agency_admin())))$q$),
      ('storage.objects', 'agency_branding_admin_delete', 'DELETE', '{authenticated}', $q$((bucket_id = 'agency-branding'::text) AND is_agency_admin())$q$, null, $q$((bucket_id = 'agency-branding'::text) AND (select is_agency_admin()))$q$, null),
      ('storage.objects', 'agency_branding_admin_read', 'SELECT', '{authenticated}', $q$((bucket_id = 'agency-branding'::text) AND is_agency_admin())$q$, null, $q$((bucket_id = 'agency-branding'::text) AND (select is_agency_admin()))$q$, null),
      ('storage.objects', 'agency_branding_admin_upload', 'INSERT', '{authenticated}', null, $q$((bucket_id = 'agency-branding'::text) AND is_agency_admin())$q$, null, $q$((bucket_id = 'agency-branding'::text) AND (select is_agency_admin()))$q$),
      ('storage.objects', 'agency_customer_files_delete', 'DELETE', '{authenticated}', $q$((bucket_id = 'agency-customer-files'::text) AND (is_active_agency_staff() OR (is_active_agency_customer() AND ((storage.foldername(name))[2] = (auth.uid())::text) AND portal_job_belongs_to_client((storage.foldername(name))[1], current_portal_client_id()))))$q$, null, $q$((bucket_id = 'agency-customer-files'::text) AND ((select is_active_agency_staff()) OR ((select is_active_agency_customer()) AND ((storage.foldername(name))[2] = ((select auth.uid()))::text) AND portal_job_belongs_to_client((storage.foldername(name))[1], (select current_portal_client_id())))))$q$, null),
      ('storage.objects', 'agency_customer_files_read', 'SELECT', '{authenticated}', $q$((bucket_id = 'agency-customer-files'::text) AND (is_active_agency_staff() OR (is_active_agency_customer() AND portal_job_belongs_to_client((storage.foldername(name))[1], current_portal_client_id()))))$q$, null, $q$((bucket_id = 'agency-customer-files'::text) AND ((select is_active_agency_staff()) OR ((select is_active_agency_customer()) AND portal_job_belongs_to_client((storage.foldername(name))[1], (select current_portal_client_id())))))$q$, null),
      ('storage.objects', 'agency_customer_files_staff_update', 'UPDATE', '{authenticated}', $q$((bucket_id = 'agency-customer-files'::text) AND is_active_agency_staff())$q$, $q$((bucket_id = 'agency-customer-files'::text) AND is_active_agency_staff())$q$, $q$((bucket_id = 'agency-customer-files'::text) AND (select is_active_agency_staff()))$q$, $q$((bucket_id = 'agency-customer-files'::text) AND (select is_active_agency_staff()))$q$),
      ('storage.objects', 'agency_customer_files_upload', 'INSERT', '{authenticated}', null, $q$((bucket_id = 'agency-customer-files'::text) AND (is_active_agency_staff() OR (is_active_agency_customer() AND ((storage.foldername(name))[2] = (auth.uid())::text) AND portal_job_belongs_to_client((storage.foldername(name))[1], current_portal_client_id()))))$q$, null, $q$((bucket_id = 'agency-customer-files'::text) AND ((select is_active_agency_staff()) OR ((select is_active_agency_customer()) AND ((storage.foldername(name))[2] = ((select auth.uid()))::text) AND portal_job_belongs_to_client((storage.foldername(name))[1], (select current_portal_client_id())))))$q$),
      ('storage.objects', 'agency_files_delete', 'DELETE', '{authenticated}', $q$((bucket_id = 'agency-files'::text) AND (is_agency_admin() OR (((storage.foldername(name))[3] = (auth.uid())::text) AND (is_active_agency_staff() OR is_active_agency_customer()))))$q$, null, $q$((bucket_id = 'agency-files'::text) AND ((select is_agency_admin()) OR (((storage.foldername(name))[3] = ((select auth.uid()))::text) AND ((select is_active_agency_staff()) OR (select is_active_agency_customer())))))$q$, null),
      ('storage.objects', 'agency_files_read', 'SELECT', '{authenticated}', $q$((bucket_id = 'agency-files'::text) AND (is_agency_admin() OR (is_active_agency_staff() AND (((storage.foldername(name))[3] = (auth.uid())::text) OR ((storage.foldername(name))[1] = 'account'::text) OR (private_file_entity((storage.foldername(name))[1]) AND can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2])))) OR (is_active_agency_customer() AND ((((storage.foldername(name))[1] = 'account'::text) AND ((storage.foldername(name))[2] = (auth.uid())::text)) OR (((storage.foldername(name))[1] = 'MediaAsset'::text) AND portal_media_visible(name))))))$q$, null, $q$((bucket_id = 'agency-files'::text) AND ((select is_agency_admin()) OR ((select is_active_agency_staff()) AND (((storage.foldername(name))[3] = ((select auth.uid()))::text) OR ((storage.foldername(name))[1] = 'account'::text) OR (private_file_entity((storage.foldername(name))[1]) AND can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2])))) OR ((select is_active_agency_customer()) AND ((((storage.foldername(name))[1] = 'account'::text) AND ((storage.foldername(name))[2] = ((select auth.uid()))::text)) OR (((storage.foldername(name))[1] = 'MediaAsset'::text) AND portal_media_visible(name))))))$q$, null),
      ('storage.objects', 'agency_files_upload', 'INSERT', '{authenticated}', null, $q$((bucket_id = 'agency-files'::text) AND ((storage.foldername(name))[3] = (auth.uid())::text) AND ((((storage.foldername(name))[1] = 'account'::text) AND ((((storage.foldername(name))[2] = (auth.uid())::text) AND (is_active_agency_staff() OR is_active_agency_customer())) OR is_agency_admin())) OR (is_active_agency_staff() AND private_file_entity((storage.foldername(name))[1]) AND (is_agency_admin() OR can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2]) OR (NOT agency_record_exists((storage.foldername(name))[1], (storage.foldername(name))[2]))))))$q$, null, $q$((bucket_id = 'agency-files'::text) AND ((storage.foldername(name))[3] = ((select auth.uid()))::text) AND ((((storage.foldername(name))[1] = 'account'::text) AND ((((storage.foldername(name))[2] = ((select auth.uid()))::text) AND ((select is_active_agency_staff()) OR (select is_active_agency_customer()))) OR (select is_agency_admin()))) OR ((select is_active_agency_staff()) AND private_file_entity((storage.foldername(name))[1]) AND ((select is_agency_admin()) OR can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2]) OR (NOT agency_record_exists((storage.foldername(name))[1], (storage.foldername(name))[2]))))))$q$);

  -- Every access rule in public and on storage.objects must be in the list.
  select string_agg(p.schemaname || '.' || p.tablename || ' ' || p.policyname, ', ' order by p.schemaname, p.tablename, p.policyname)
    into unknown
  from pg_policies p
  where (p.schemaname = 'public' or (p.schemaname = 'storage' and p.tablename = 'objects'))
    and not exists (
      select 1 from policy_speed_rules r
      where r.table_name = p.schemaname || '.' || p.tablename and r.policy_name = p.policyname);
  if unknown is not null then
    raise exception 'Nothing was changed. These access rules are not in this migration''s list: %.', unknown;
  end if;

  for item in select * from policy_speed_rules order by table_name, policy_name loop
    select p.cmd, p.roles::text as roles, p.qual, p.with_check into current_rule
    from pg_policies p
    where p.schemaname || '.' || p.tablename = item.table_name and p.policyname = item.policy_name;
    if current_rule.cmd is null then
      raise exception 'Nothing was changed. The access rule % on % is missing.', item.policy_name, item.table_name;
    end if;
    if current_rule.cmd <> item.command or current_rule.roles <> item.roles then
      raise exception 'Nothing was changed. The access rule % on % is for % %, not % % as expected.',
        item.policy_name, item.table_name, current_rule.cmd, current_rule.roles, item.command, item.roles;
    end if;

    -- The database's own form of the new text, then of the old text: set it, read it
    -- back, and undo (the block ends with an error that is caught, which undoes it).
    begin
      execute format('alter policy %I on %s', item.policy_name, item.table_name)
        || case when item.new_using is not null then ' using (' || item.new_using || ')' else '' end
        || case when item.new_check is not null then ' with check (' || item.new_check || ')' else '' end;
      select p.qual, p.with_check into probe_using, probe_check
      from pg_policies p
      where p.schemaname || '.' || p.tablename = item.table_name and p.policyname = item.policy_name;
      new_using := probe_using;
      new_check := probe_check;
      raise exception 'probe' using errcode = 'PRB01';
    exception when sqlstate 'PRB01' then
      null;
    end;
    begin
      execute format('alter policy %I on %s', item.policy_name, item.table_name)
        || case when item.old_using is not null then ' using (' || item.old_using || ')' else '' end
        || case when item.old_check is not null then ' with check (' || item.old_check || ')' else '' end;
      select p.qual, p.with_check into probe_using, probe_check
      from pg_policies p
      where p.schemaname || '.' || p.tablename = item.table_name and p.policyname = item.policy_name;
      old_using := probe_using;
      old_check := probe_check;
      raise exception 'probe' using errcode = 'PRB01';
    exception when sqlstate 'PRB01' then
      null;
    end;

    -- Already in its new form: nothing to do.
    continue when current_rule.qual is not distinct from new_using and current_rule.with_check is not distinct from new_check;
    if current_rule.qual is distinct from old_using or current_rule.with_check is distinct from old_check then
      raise exception 'Nothing was changed. The access rule % on % is not what this migration expects: USING (%) WITH CHECK (%).',
        item.policy_name, item.table_name, coalesce(current_rule.qual, '-'), coalesce(current_rule.with_check, '-');
    end if;

    execute format('alter policy %I on %s', item.policy_name, item.table_name)
      || case when item.new_using is not null then ' using (' || item.new_using || ')' else '' end
      || case when item.new_check is not null then ' with check (' || item.new_check || ')' else '' end;
    changed := changed + 1;
  end loop;

  raise notice 'Access rules made faster: %.', changed;
end
$speed$;
