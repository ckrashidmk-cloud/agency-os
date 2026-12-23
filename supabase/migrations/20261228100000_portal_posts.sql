-- Clients approve posts in the customer portal.
--
--   * PortalPost: a safe copy of a SocialPost for the customer portal, following the
--     PortalService / JobWorkItem pattern. It holds only the title, caption, hashtags,
--     platforms, format, publish date and time, media, approval deadline, a portal
--     stage (waiting / approved / changes_requested) and the client's own comment.
--     Never internal notes, briefs, design instructions, assignees or the internal
--     stage. Created when a post reaches client_approval, kept in step by triggers
--     (post and media changes), removed when the post goes back to production,
--     is rejected or failed, or is deleted.
--   * Customers read PortalPost records for their own client only (customer read
--     policy, restated from 20261115000000 with PortalPost added). They still cannot
--     read SocialPost, MediaAsset or ApprovalLog, and nobody signed in can write a
--     PortalPost directly.
--   * Customers respond only through respond_to_portal_post(): approve, or request
--     changes with a comment. It checks the customer is active and belongs to the
--     post's client, that the post is still waiting, and that the post has not
--     changed since they opened it (version). It then moves the post to approved or
--     revisions and adds a permanent ApprovalLog entry (who, when, comment).
--   * The narrow route: the SocialPost and ApprovalLog triggers let a change through
--     only when respond_to_portal_post has set a transaction-local flag AND the
--     statement runs as the function's owner. Signed-in users always run as the
--     `authenticated` role, so they cannot imitate it even if they could set the flag.
--   * SocialPost: the client's decision fields (client_decision, client_decision_comment,
--     client_decided_at, client_decided_by) can be written only by that route or an admin.
--   * Unchanged: every other policy and trigger rule.
--
-- Requires 20261228000000_client_project_staff_limits.sql.

-- ---------------------------------------------------------------------------
-- 1. The trusted route
-- ---------------------------------------------------------------------------

-- True only inside respond_to_portal_post. Deliberately NOT security definer:
-- current_user must be the role running the statement. A signed-in request runs as
-- `authenticated` (or `anon`); only a security-definer function runs as its owner.
create or replace function public.is_portal_post_response()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(current_setting('agency.portal_post_response', true), '') = 'on'
    and current_user not in ('authenticated', 'anon');
$$;

-- ---------------------------------------------------------------------------
-- 2. Building the safe copy
-- ---------------------------------------------------------------------------

-- What the customer sees and approves. Its md5 is the version they respond to.
create or replace function public.portal_post_content(target_post_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'title', coalesce(post.payload ->> 'title', ''),
    'caption', coalesce(post.payload ->> 'caption', ''),
    'hashtags', coalesce(nullif(post.payload ->> 'hashtag_groups', ''), post.payload ->> 'hashtags', ''),
    'platforms', (
      select coalesce(jsonb_agg(distinct value), '[]'::jsonb)
      from (
        select post.payload ->> 'platform' as value
        union all
        select jsonb_array_elements_text(
          case when jsonb_typeof(post.payload -> 'also_publish_on') = 'array'
            then post.payload -> 'also_publish_on' else '[]'::jsonb end
        )
      ) platforms
      where nullif(value, '') is not null
    ),
    'content_format', coalesce(post.payload ->> 'content_format', ''),
    'publish_date', coalesce(post.payload ->> 'publish_date', ''),
    'publish_time', coalesce(post.payload ->> 'publish_time', ''),
    'media', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'url', media.payload ->> 'file_url',
          'type', coalesce(media.payload ->> 'asset_type', 'image'),
          'name', coalesce(media.payload ->> 'file_name', '')
        ) order by media.created_at, media.record_id), '[]'::jsonb)
      from public.agency_records media
      where media.entity = 'MediaAsset'
        and media.payload ->> 'post_id' = post.record_id
        and nullif(media.payload ->> 'file_url', '') is not null
    )
  )
  from public.agency_records post
  where post.entity = 'SocialPost'
    and post.record_id = target_post_id;
$$;

revoke all on function public.portal_post_content(text) from public, anon, authenticated;

-- waiting / approved / changes_requested, or null when the client should not see it.
create or replace function public.portal_post_stage(post jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when public.social_post_stage(post) = 'client_approval' then 'waiting'
    when public.social_post_stage(post) in ('approved', 'scheduled', 'published')
      or post ->> 'status' = 'published' then 'approved'
    when public.social_post_stage(post) = 'revisions'
      and post ->> 'client_decision' = 'changes_requested' then 'changes_requested'
    else null
  end;
$$;

-- Create, update or remove a post's PortalPost. A post that the client never saw
-- (approved internally without client_approval) is not added later.
create or replace function public.refresh_portal_post(target_post_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  post record;
  portal_stage text;
  content jsonb;
  portal_payload jsonb;
begin
  select record_id, payload into post
  from public.agency_records
  where entity = 'SocialPost' and record_id = target_post_id;

  portal_stage := case when post.record_id is null then null else public.portal_post_stage(post.payload) end;
  if portal_stage is null then
    delete from public.agency_records where entity = 'PortalPost' and record_id = target_post_id;
    return;
  end if;

  content := public.portal_post_content(target_post_id);
  portal_payload := content || jsonb_build_object(
    'id', post.record_id,
    'post_id', post.record_id,
    'client_id', post.payload ->> 'client_id',
    'approval_deadline', coalesce(post.payload ->> 'approval_deadline', ''),
    'stage', portal_stage,
    'client_decision', coalesce(post.payload ->> 'client_decision', ''),
    'client_comment', coalesce(post.payload ->> 'client_decision_comment', ''),
    'client_decided_at', coalesce(post.payload ->> 'client_decided_at', ''),
    'version', md5(content::text)
  );

  if portal_stage = 'waiting' then
    insert into public.agency_records (entity, record_id, payload)
    values ('PortalPost', post.record_id, portal_payload)
    on conflict (entity, record_id) do update
      set payload = excluded.payload,
          updated_at = now()
      where public.agency_records.payload is distinct from excluded.payload;
  else
    update public.agency_records
    set payload = portal_payload,
        updated_at = now()
    where entity = 'PortalPost'
      and record_id = post.record_id
      and payload is distinct from portal_payload;
  end if;
end;
$$;

revoke all on function public.refresh_portal_post(text) from public, anon, authenticated;

create or replace function public.sync_portal_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    if old.entity = 'SocialPost' then
      perform public.refresh_portal_post(old.record_id);
    elsif old.entity = 'MediaAsset' then
      perform public.refresh_portal_post(old.payload ->> 'post_id');
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if new.entity = 'SocialPost' then
      perform public.refresh_portal_post(new.record_id);
    elsif new.entity = 'MediaAsset' then
      perform public.refresh_portal_post(new.payload ->> 'post_id');
    end if;
    return new;
  end if;
  return old;
end;
$$;

revoke all on function public.sync_portal_post() from public, anon, authenticated;

drop trigger if exists agency_records_sync_portal_post on public.agency_records;
create trigger agency_records_sync_portal_post
after insert or update or delete on public.agency_records
for each row
execute function public.sync_portal_post();

-- Nobody signed in writes a PortalPost directly; only the sync above (which runs as
-- its owner) does.
create or replace function public.enforce_portal_post_read_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.entity = 'PortalPost' or (tg_op = 'UPDATE' and old.entity = 'PortalPost'))
    and current_user in ('authenticated', 'anon')
  then
    raise exception 'Portal posts follow the content calendar and cannot be edited directly.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_portal_post_read_only() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_portal_post_read_only on public.agency_records;
create trigger agency_records_enforce_portal_post_read_only
before insert or update on public.agency_records
for each row
execute function public.enforce_portal_post_read_only();

-- ---------------------------------------------------------------------------
-- 3. Customers read their own client's PortalPost records
-- ---------------------------------------------------------------------------

drop policy if exists agency_records_customer_read on public.agency_records;
create policy agency_records_customer_read
  on public.agency_records for select to authenticated
  using (
    public.is_active_agency_customer()
    and (
      (
        entity in (
          'ClientPortalProfile', 'JobRequest', 'JobWorkItem', 'JobDelivery',
          'JobHoursSummary', 'ClientProfileChangeRequest', 'PortalService',
          -- New in this migration.
          'PortalPost'
        )
        and payload ->> 'client_id' = public.current_portal_client_id()
      )
      or entity = 'PortalService'
    )
  );

-- ---------------------------------------------------------------------------
-- 4. The customer's response
-- ---------------------------------------------------------------------------

create or replace function public.respond_to_portal_post(
  target_post_id text,
  approve boolean,
  response_comment text,
  seen_version text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  customer_client_id text;
  post_payload jsonb;
  current_version text;
  comment_text text := left(trim(coalesce(response_comment, '')), 2000);
  decision text := case when approve then 'approved' else 'changes_requested' end;
  log_id text := gen_random_uuid()::text;
  customer_name text;
begin
  if approve is null then
    raise exception 'Choose approve or request changes.' using errcode = '22023';
  end if;
  if not public.is_active_agency_customer() then
    raise exception 'Only an active client account can respond to posts.' using errcode = '42501';
  end if;

  customer_client_id := public.current_portal_client_id();
  select payload into post_payload
  from public.agency_records
  where entity = 'SocialPost'
    and record_id = target_post_id
    and payload ->> 'client_id' = customer_client_id
  for update;

  if post_payload is null then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if public.social_post_stage(post_payload) <> 'client_approval'
    or not exists (
      select 1 from public.agency_records
      where entity = 'PortalPost' and record_id = target_post_id
    )
  then
    raise exception 'This post is not waiting for your approval.' using errcode = '22023';
  end if;
  if not approve and comment_text = '' then
    raise exception 'Please tell us what you would like changed.' using errcode = '22023';
  end if;

  current_version := md5(public.portal_post_content(target_post_id)::text);
  if seen_version is distinct from current_version then
    raise exception 'This post has changed since you opened it. Please review the new version.' using errcode = 'P0409';
  end if;

  select coalesce(nullif(full_name, ''), email) into customer_name
  from public.agency_profiles where id = auth.uid();

  perform set_config('agency.portal_post_response', 'on', true);

  update public.agency_records
  set payload = payload
        || jsonb_build_object(
          'workflow_stage', case when approve then 'approved' else 'revisions' end,
          'client_decision', decision,
          'client_decision_comment', comment_text,
          'client_decided_at', now(),
          'client_decided_by', auth.uid()::text,
          'client_decided_by_name', coalesce(customer_name, ''),
          'updated_date', now()
        )
        || case when approve then '{}'::jsonb else jsonb_build_object('status', 'needs_edit') end,
      updated_at = now()
  where entity = 'SocialPost'
    and record_id = target_post_id;

  insert into public.agency_records (entity, record_id, payload)
  values ('ApprovalLog', log_id, jsonb_build_object(
    'id', log_id,
    'post_id', target_post_id,
    'client_id', customer_client_id,
    'status', case when approve then 'approved' else 'needs_edit' end,
    'source', 'customer_portal',
    'customer_id', auth.uid()::text,
    'customer_name', coalesce(customer_name, ''),
    'client_feedback', comment_text,
    'version', current_version,
    'created_date', now()
  ));

  perform set_config('agency.portal_post_response', '', true);
  return decision;
end;
$$;

revoke all on function public.respond_to_portal_post(text, boolean, text, text) from public, anon;
grant execute on function public.respond_to_portal_post(text, boolean, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. SocialPost and ApprovalLog rules accept the trusted route
--    (both restated from 20261227000000; additions marked)
-- ---------------------------------------------------------------------------

create or replace function public.enforce_social_post_approval_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  staff_stages constant text[] := array['planned', 'writing', 'design', 'internal_review', 'client_approval'];
  staff_statuses constant text[] := array['draft', 'internal_review', 'client_review'];
  locked_fields constant text[] := array[
    'title', 'caption', 'hashtags', 'hashtag_groups', 'platform',
    'also_publish_on', 'content_format', 'cover_image_url',
    'publish_date', 'publish_time', 'creative_brief', 'design_instructions', 'client_feedback'
  ];
  -- New in this migration: written only by the client's response (or an admin).
  decision_fields constant text[] := array[
    'client_decision', 'client_decision_comment', 'client_decided_at',
    'client_decided_by', 'client_decided_by_name'
  ];
  new_stage text := public.social_post_stage(new.payload);
  old_stage text;
  field text;
begin
  if new.entity <> 'SocialPost' and (tg_op = 'INSERT' or old.entity <> 'SocialPost') then
    return new;
  end if;

  -- New in this migration: the customer's response, from respond_to_portal_post only.
  if public.is_portal_post_response() then
    return new;
  end if;

  if auth.uid() is null or public.is_agency_admin() then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.entity is distinct from old.entity then
    raise exception 'Only an administrator can change the record type of a post.' using errcode = '42501';
  end if;

  -- New in this migration.
  foreach field in array decision_fields loop
    if public.social_post_field(new.payload, field)
      is distinct from (case when tg_op = 'UPDATE' then public.social_post_field(old.payload, field) end)
    then
      raise exception 'Only the client can record their decision.' using errcode = '42501';
    end if;
  end loop;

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

create or replace function public.enforce_approval_log_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.entity <> 'ApprovalLog' and (tg_op = 'INSERT' or old.entity <> 'ApprovalLog') then
    return new;
  end if;

  if auth.uid() is null then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    raise exception 'Approval history cannot be edited.' using errcode = '42501';
  end if;

  -- New in this migration: the customer's response, from respond_to_portal_post only.
  if public.is_portal_post_response() then
    return new;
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

revoke all on function public.enforce_approval_log_rules() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Posts already waiting for client approval get their PortalPost now
-- ---------------------------------------------------------------------------

do $$
declare
  waiting record;
begin
  for waiting in
    select record_id from public.agency_records
    where entity = 'SocialPost' and public.social_post_stage(payload) = 'client_approval'
  loop
    perform public.refresh_portal_post(waiting.record_id);
  end loop;
end;
$$;
