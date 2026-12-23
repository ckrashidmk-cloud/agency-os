-- Content Calendar phase 2: who can read clients through posts, who can approve
-- posts, and who can plan.
--
--   * Staff assigned to a SocialPost (copywriter, designer, account manager, or the
--     legacy assigned_to) can READ that post's Client record. Read only: the Client
--     update rule is unchanged.
--   * SocialPost stages: staff may create posts and move them only between
--     planned, writing, design, internal_review and client_approval. Moving a post
--     to any other stage (approved, rejected, published, scheduled, revisions,
--     failed) is admin-only. Staff may keep editing the content of a post whose
--     stage they do not change, except a published post, which only admins may
--     change at all. Enforced by a trigger because policies cannot see the old row.
--   * MonthlyPlan and Campaign: only admins create or update (everyone still reads).
--   * Unchanged: deletes (admin-only), customer policies (agency_records_customer_*),
--     and the Task, TimeLog, financial and settings rules. Each policy below is the
--     live definition (20261223000000 for select, 20261224000000 for insert and
--     update) with only the lines marked "New in this migration" added.
--
-- Requires 20261223000000_restrict_financial_records.sql and
-- 20261224000000_restrict_service_and_timelog_writes.sql.

-- ---------------------------------------------------------------------------
-- 1. Staff on a post can read its client
-- ---------------------------------------------------------------------------

create or replace function public.is_agency_post_client_assignee(target_client_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.agency_records post
      where post.entity = 'SocialPost'
        and post.payload ->> 'client_id' = target_client_id
        and auth.uid()::text in (
          coalesce(post.payload ->> 'assigned_copywriter', ''),
          coalesce(post.payload ->> 'assigned_designer', ''),
          coalesce(post.payload ->> 'account_manager', ''),
          coalesce(post.payload ->> 'assigned_to', '')
        )
    );
$$;

revoke all on function public.is_agency_post_client_assignee(text) from public, anon;
grant execute on function public.is_agency_post_client_assignee(text) to authenticated;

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
      -- New in this migration: staff assigned to one of the client's posts.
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
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget'
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. MonthlyPlan and Campaign become admin-only to create or edit
-- ---------------------------------------------------------------------------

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
        -- New in this migration.
        'MonthlyPlan', 'Campaign'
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
        -- New in this migration.
        'MonthlyPlan', 'Campaign'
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
        -- New in this migration.
        'MonthlyPlan', 'Campaign'
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. SocialPost approval rules
-- ---------------------------------------------------------------------------

-- A post's stage. Older posts may only have `status`, so map those values.
create or replace function public.social_post_stage(post jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(
    nullif(post ->> 'workflow_stage', ''),
    case post ->> 'status'
      when 'draft' then 'planned'
      when 'client_review' then 'client_approval'
      when 'needs_edit' then 'revisions'
      else nullif(post ->> 'status', '')
    end,
    'planned'
  );
$$;

create or replace function public.enforce_social_post_approval_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  staff_stages constant text[] := array['planned', 'writing', 'design', 'internal_review', 'client_approval'];
  staff_statuses constant text[] := array['draft', 'internal_review', 'client_review'];
  new_stage text := public.social_post_stage(new.payload);
  old_stage text;
begin
  if new.entity <> 'SocialPost' and (tg_op = 'INSERT' or old.entity <> 'SocialPost') then
    return new;
  end if;

  -- Only end-user requests are checked; admins and server-side jobs are not limited.
  if auth.uid() is null or public.is_agency_admin() then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.entity is distinct from old.entity then
    raise exception 'Only an administrator can change the record type of a post.' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    old_stage := public.social_post_stage(old.payload);
    if old_stage = 'published' or old.payload ->> 'status' = 'published' then
      raise exception 'Only an administrator can change a published post.' using errcode = '42501';
    end if;
  end if;

  if new_stage is distinct from old_stage and not (new_stage = any(staff_stages)) then
    raise exception 'Only an administrator can move a post to "%".', new_stage using errcode = '42501';
  end if;

  if coalesce(new.payload ->> 'status', 'draft') is distinct from (case when tg_op = 'UPDATE' then coalesce(old.payload ->> 'status', 'draft') end)
    and not (coalesce(new.payload ->> 'status', 'draft') = any(staff_statuses))
  then
    raise exception 'Only an administrator can set a post''s status to "%".', new.payload ->> 'status' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_social_post_approval_rules on public.agency_records;
-- Fires on every row (not only SocialPost) so a post cannot escape the rule by
-- having its entity changed; the function returns at once for other records.
create trigger agency_records_enforce_social_post_approval_rules
before insert or update on public.agency_records
for each row
execute function public.enforce_social_post_approval_rules();

revoke all on function public.enforce_social_post_approval_rules() from public, anon, authenticated;
