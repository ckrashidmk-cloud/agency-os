-- Approval history, task client access, more locked post fields, and staff media
-- deletes.
--
--   * ApprovalLog: staff may add only "pending" entries, with no approved_by and no
--     action, for a post they can work on (assigned to it, or able to read its
--     client). Approved, rejected, needs_edit and reopened entries are admin-only.
--     Nobody, admins included, can edit an entry once written.
--   * Task: staff may create a task, or change its client or project, only for a
--     client or project they can already read. The task being written never counts
--     as the reason. A client also counts when it is the client of a project on the
--     same task that they can read. Tasks with no client and no project stay allowed.
--   * SocialPost: on approved and scheduled posts, staff also cannot change
--     publish_date, publish_time, creative_brief, design_instructions or
--     client_feedback. Internal notes stay editable.
--   * MediaAsset: staff may delete media from a post they are assigned to, unless
--     the post is approved, scheduled or published. All other deletes stay admin-only.
--   * Unchanged: every existing policy (customer, Task, TimeLog, financial, planning
--     and the admin delete policy) and every earlier trigger rule. The only policy
--     added is a narrow extra delete policy for media.
--
-- Requires 20261226000000_lock_approved_posts.sql.

-- ---------------------------------------------------------------------------
-- 1. ApprovalLog
-- ---------------------------------------------------------------------------

-- Can the signed-in user work on this post? Assigned to it, or able to read its
-- client by the same routes that let them create posts for that client.
create or replace function public.can_work_on_social_post(target_post_id text)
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
        and post.record_id = target_post_id
        and (
          public.is_self_on_post(post.payload)
          or public.can_read_client_without_post(post.payload ->> 'client_id', null)
        )
    );
$$;

revoke all on function public.can_work_on_social_post(text) from public, anon;
grant execute on function public.can_work_on_social_post(text) to authenticated;

create or replace function public.enforce_approval_log_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.entity <> 'ApprovalLog' and (tg_op = 'INSERT' or old.entity <> 'ApprovalLog') then
    return new;
  end if;

  -- Server-side jobs are not limited.
  if auth.uid() is null then
    return new;
  end if;

  -- Approval history is permanent: nobody edits an entry, or turns a record into
  -- or out of one.
  if tg_op = 'UPDATE' then
    raise exception 'Approval history cannot be edited.' using errcode = '42501';
  end if;

  if public.is_agency_admin() then
    return new;
  end if;

  if coalesce(nullif(new.payload ->> 'status', ''), 'pending') <> 'pending'
    or nullif(new.payload ->> 'approved_by', '') is not null
    or nullif(new.payload ->> 'action', '') is not null
  then
    raise exception 'Only an administrator can record an approval decision.' using errcode = '42501';
  end if;

  if not public.can_work_on_social_post(new.payload ->> 'post_id') then
    raise exception 'You can only add approval history to posts you work on.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_approval_log_rules on public.agency_records;
-- Fires on every row so a record cannot escape the rule by changing its entity.
create trigger agency_records_enforce_approval_log_rules
before insert or update on public.agency_records
for each row
execute function public.enforce_approval_log_rules();

revoke all on function public.enforce_approval_log_rules() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Task client and project access
-- ---------------------------------------------------------------------------

-- Can the signed-in user read this Client or Project without counting the given
-- task? Same routes as is_agency_resource_assigned and the Client read policy:
-- admin, listed on the user's profile, a task (other than this one) assigned to
-- them or their team, or (clients only) assigned to one of the client's posts.
create or replace function public.can_read_resource_without_task(
  resource_entity text,
  resource_id text,
  excluded_task_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  member_payload jsonb;
begin
  if auth.uid() is null or nullif(resource_id, '') is null then
    return false;
  end if;
  if public.is_agency_admin() then
    return true;
  end if;

  select payload into member_payload
  from public.agency_records
  where entity = 'User' and record_id = auth.uid()::text;

  if found then
    if resource_entity = 'Client'
      and coalesce(nullif(member_payload ->> 'assigned_clients_json', '')::jsonb, '[]'::jsonb) ? resource_id
    then
      return true;
    end if;
    if resource_entity = 'Project'
      and coalesce(nullif(member_payload ->> 'assigned_projects_json', '')::jsonb, '[]'::jsonb) ? resource_id
    then
      return true;
    end if;
  end if;

  if resource_entity = 'Client' and public.is_agency_post_client_assignee(resource_id) then
    return true;
  end if;

  return exists (
    select 1
    from public.agency_records task
    left join public.agency_records project
      on project.entity = 'Project'
     and project.record_id = task.payload ->> 'project_id'
    where task.entity = 'Task'
      and task.record_id <> coalesce(excluded_task_id, '')
      and (
        public.is_agency_team_task_assignment(task.payload ->> 'assigned_to')
        or public.is_agency_team_task_assignment(task.payload ->> 'reviewer_id')
      )
      and (
        (resource_entity = 'Project' and task.payload ->> 'project_id' = resource_id)
        or (resource_entity = 'Client' and coalesce(task.payload ->> 'client_id', project.payload ->> 'client_id') = resource_id)
      )
  );
end;
$$;

revoke all on function public.can_read_resource_without_task(text, text, text) from public, anon;
grant execute on function public.can_read_resource_without_task(text, text, text) to authenticated;

create or replace function public.enforce_task_client_access()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  new_client text := nullif(new.payload ->> 'client_id', '');
  new_project text := nullif(new.payload ->> 'project_id', '');
  project_client text;
  project_ok boolean;
begin
  if new.entity <> 'Task' and (tg_op = 'INSERT' or old.entity <> 'Task') then
    return new;
  end if;

  if auth.uid() is null or public.is_agency_admin() then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.entity is distinct from old.entity then
    raise exception 'Only an administrator can change the record type of a task.' using errcode = '42501';
  end if;

  -- Only a new task, or a change of client or project, is checked.
  if tg_op = 'UPDATE'
    and new_client is not distinct from nullif(old.payload ->> 'client_id', '')
    and new_project is not distinct from nullif(old.payload ->> 'project_id', '')
  then
    return new;
  end if;

  if new_project is not null then
    project_ok := public.can_read_resource_without_task('Project', new_project, new.record_id);
    if not project_ok then
      raise exception 'You can only add tasks to projects you already work on.' using errcode = '42501';
    end if;
    select payload ->> 'client_id' into project_client
    from public.agency_records
    where entity = 'Project' and record_id = new_project;
  end if;

  if new_client is not null
    and new_client is distinct from project_client
    and not public.can_read_resource_without_task('Client', new_client, new.record_id)
  then
    raise exception 'You can only add tasks for clients you already work with.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_task_client_access on public.agency_records;
-- Fires on every row so a task cannot escape the rule by changing its entity.
create trigger agency_records_enforce_task_client_access
before insert or update on public.agency_records
for each row
execute function public.enforce_task_client_access();

revoke all on function public.enforce_task_client_access() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. SocialPost rules (replaces the 20261226000000 version; only locked_fields grows)
-- ---------------------------------------------------------------------------

create or replace function public.enforce_social_post_approval_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  staff_stages constant text[] := array['planned', 'writing', 'design', 'internal_review', 'client_approval'];
  staff_statuses constant text[] := array['draft', 'internal_review', 'client_review'];
  -- Fields staff cannot change on an approved or scheduled post.
  locked_fields constant text[] := array[
    'title', 'caption', 'hashtags', 'hashtag_groups', 'platform',
    'also_publish_on', 'content_format', 'cover_image_url',
    -- New in this migration.
    'publish_date', 'publish_time', 'creative_brief', 'design_instructions', 'client_feedback'
  ];
  new_stage text := public.social_post_stage(new.payload);
  old_stage text;
  field text;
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

    if old_stage in ('approved', 'scheduled') then
      if new_stage is distinct from old_stage then
        raise exception 'This post is %. Ask an admin to reopen it.', old_stage using errcode = '42501';
      end if;
      foreach field in array locked_fields loop
        if public.social_post_field(new.payload, field) is distinct from public.social_post_field(old.payload, field) then
          raise exception 'This post is %. Ask an admin to reopen it.', old_stage using errcode = '42501';
        end if;
      end loop;
    end if;

    if old_stage = 'revisions' and new_stage is distinct from old_stage
      and new_stage not in ('writing', 'design')
    then
      raise exception 'A post in revisions can only go back to writing or design.' using errcode = '42501';
    end if;

    if (new.payload ->> 'client_id') is distinct from (old.payload ->> 'client_id') then
      raise exception 'Only an administrator can change a post''s client.' using errcode = '42501';
    end if;

    if public.is_self_on_post(new.payload)
      and not public.is_self_on_post(old.payload)
      and not public.can_read_client_without_post(new.payload ->> 'client_id', new.record_id)
    then
      raise exception 'You can only assign yourself to posts for clients you already work with.' using errcode = '42501';
    end if;
  else
    if not public.can_read_client_without_post(new.payload ->> 'client_id', new.record_id) then
      raise exception 'You can only create posts for clients you already work with.' using errcode = '42501';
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

revoke all on function public.enforce_social_post_approval_rules() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Staff may delete media from their own unlocked posts
-- ---------------------------------------------------------------------------

create or replace function public.can_delete_post_media(target_post_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and not public.is_locked_social_post(target_post_id)
    and exists (
      select 1
      from public.agency_records post
      where post.entity = 'SocialPost'
        and post.record_id = target_post_id
        and public.is_self_on_post(post.payload)
    );
$$;

revoke all on function public.can_delete_post_media(text) from public, anon;
grant execute on function public.can_delete_post_media(text) to authenticated;

-- Added alongside agency_records_admin_delete (policies of the same kind are OR-ed),
-- so admins keep deleting everything and staff gain only this one case.
drop policy if exists agency_records_staff_delete_own_post_media on public.agency_records;
create policy agency_records_staff_delete_own_post_media
  on public.agency_records for delete to authenticated
  using (
    public.is_active_agency_staff()
    and entity = 'MediaAsset'
    and public.can_delete_post_media(payload ->> 'post_id')
  );
