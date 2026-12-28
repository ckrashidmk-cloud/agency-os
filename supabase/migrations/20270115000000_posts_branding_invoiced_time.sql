-- 20270115000000_posts_branding_invoiced_time
--
-- 1. Empty posts: a post goes to client approval, or is approved by the client,
--    only with a caption and at least one image or video. An admin may choose
--    "No image needed". Posts already waiting are not changed; they are listed
--    below when this migration runs.
-- 2. Portal branding: portal_branding() gives active customers the workspace
--    name, logo and colours, and nothing else.
-- 3. Invoiced time: only admins link time entries to invoices or mark them as
--    already invoiced; staff cannot edit or delete invoiced time. Cancelling an
--    invoice releases its time, a revision moves it to the new invoice, and
--    deleting an invoice releases it.
-- 4. Change time: every update of a record sets its updated_at.
--
-- No access policy changes: workspace settings are already admin-write and
-- staff-read, and customers cannot read them.

-- ---------------------------------------------------------------------------
-- 1. Empty posts
-- ---------------------------------------------------------------------------

-- A caption, and an image or video (a media file or a cover image), or "No image needed".
-- Runs with the caller's own access (not security definer), so it reveals nothing
-- they could not read; the post rule and the portal response call it.
create or replace function public.social_post_ready(target_post_id text, post jsonb)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(trim(post ->> 'caption'), '') <> ''
    and (
      coalesce((post ->> 'no_media_needed')::boolean, false)
      or coalesce(trim(post ->> 'cover_image_url'), '') <> ''
      or exists (
        select 1 from public.agency_records media
        where media.entity = 'MediaAsset'
          and media.payload ->> 'post_id' = target_post_id
          and coalesce(media.payload ->> 'asset_type', 'image') in ('image', 'video')
          and coalesce(media.payload ->> 'file_url', '') <> ''
      )
    );
$$;

-- The post rule runs as the person saving, so they must be able to call it.
revoke all on function public.social_post_ready(text, jsonb) from public, anon;
grant execute on function public.social_post_ready(text, jsonb) to authenticated;

-- Restated from 20261230000000_client_decision_lifecycle.sql; additions marked "New in 20270115".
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
  decision_fields constant text[] := array[
    'client_decision', 'client_decision_comment', 'client_decided_at',
    'client_decided_by', 'client_decided_by_name', 'client_previous_comment'
  ];
  new_stage text := public.social_post_stage(new.payload);
  old_stage text;
  field text;
begin
  if new.entity <> 'SocialPost' and (tg_op = 'INSERT' or old.entity <> 'SocialPost') then
    return new;
  end if;

  if public.is_portal_post_response() then
    return new;
  end if;

  if auth.uid() is null then
    return new;
  end if;

  -- New in 20270115: a post goes to the client only with a caption and at least
  -- one image or video (or "No image needed", set by an admin). Checked when it
  -- moves into client approval, for admins too; posts already waiting are left as they are.
  if new.entity = 'SocialPost' and new_stage = 'client_approval'
    and (tg_op = 'INSERT' or old.entity <> 'SocialPost' or public.social_post_stage(old.payload) <> 'client_approval')
    and not public.social_post_ready(new.record_id, new.payload)
  then
    raise exception 'Add a caption and at least one image or video before sending this to the client.' using errcode = '23514';
  end if;

  -- New in this migration: the decision fields are the client's, for admins too.
  -- Only respond_to_portal_post sets them (returned above), and only the
  -- reset_client_decision trigger clears them (it runs after this rule).
  if new.entity = 'SocialPost' then
    foreach field in array decision_fields loop
      if public.social_post_field(new.payload, field)
        is distinct from (case when tg_op = 'UPDATE' and old.entity = 'SocialPost' then public.social_post_field(old.payload, field) end)
      then
        raise exception 'Only the client can record their decision.' using errcode = '42501';
      end if;
    end loop;
  end if;

  if public.is_agency_admin() then
    -- New in this migration: what the client approved changes only by sending it back.
    if tg_op = 'UPDATE' and old.entity = 'SocialPost' and new.entity = 'SocialPost'
      and public.is_client_approved_post(old.payload)
      and new_stage <> 'client_approval'
      -- Media rows do not change in a post update (they have their own rule below),
      -- so comparing the post's own client-visible fields is enough.
      and public.portal_post_fields(new.payload) is distinct from public.portal_post_fields(old.payload)
    then
      raise exception 'The client approved this post. Send it back to the client to change what they see.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- New in 20270115: only an administrator decides that a post needs no image.
  if public.social_post_field(new.payload, 'no_media_needed')
    is distinct from (case when tg_op = 'UPDATE' and old.entity = 'SocialPost' then public.social_post_field(old.payload, 'no_media_needed') end)
  then
    raise exception 'Only an administrator can choose "No image needed".' using errcode = '42501';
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

-- Restated from 20261228100000_portal_posts.sql; the addition is marked "New in 20270115".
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
  -- New in 20270115: an empty post cannot be approved, also one sent before this
  -- rule existed. The client can still request changes.
  if approve and not public.social_post_ready(target_post_id, post_payload) then
    raise exception 'This post is still being prepared.' using errcode = 'P0422';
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

-- Posts already waiting for the client without a caption or an image: listed, not changed.
do $$
declare
  post record;
  waiting integer := 0;
begin
  for post in
    select record_id, payload ->> 'title' as title, payload ->> 'client_id' as client_id, payload ->> 'publish_date' as publish_date
    from public.agency_records
    where entity = 'SocialPost'
      and public.social_post_stage(payload) = 'client_approval'
      and not public.social_post_ready(record_id, payload)
    order by payload ->> 'publish_date'
  loop
    waiting := waiting + 1;
    raise notice 'Waiting without caption or image: % (%), client %, publish %', coalesce(post.title, '(no title)'), post.record_id, post.client_id, post.publish_date;
  end loop;
  raise notice 'Posts waiting for the client without a caption or an image: %', waiting;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Portal branding
-- ---------------------------------------------------------------------------

create or replace function public.portal_branding()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  settings jsonb;
begin
  if not public.is_active_agency_customer() then
    raise exception 'Only an active client account can see the portal branding.' using errcode = '42501';
  end if;
  select payload into settings
  from public.agency_records
  where entity = 'WorkspaceSettings'
  order by created_at, record_id
  limit 1;
  -- Only these fields: never bank details, tax numbers, email or other settings.
  return jsonb_build_object(
    'workspace_name', coalesce(settings ->> 'workspace_name', ''),
    'logo_url', coalesce(settings ->> 'logo_url', ''),
    'primary_hex', coalesce(settings ->> 'primary_hex', ''),
    'secondary_hex', coalesce(settings ->> 'secondary_hex', ''),
    'accent_hex', coalesce(settings ->> 'accent_hex', '')
  );
end;
$$;

revoke all on function public.portal_branding() from public, anon;
grant execute on function public.portal_branding() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Invoiced time
-- ---------------------------------------------------------------------------

create or replace function public.time_log_is_invoiced(log jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(log ->> 'invoice_id', '') <> '' or coalesce((log ->> 'already_invoiced')::boolean, false);
$$;

revoke all on function public.time_log_is_invoiced(jsonb) from public, anon;
grant execute on function public.time_log_is_invoiced(jsonb) to authenticated;

create or replace function public.enforce_time_log_invoice_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_agency_admin() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'INSERT' then
    if new.entity = 'TimeLog' and public.time_log_is_invoiced(new.payload) then
      raise exception 'Only an administrator can mark time as invoiced.' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.entity <> 'TimeLog' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if public.time_log_is_invoiced(old.payload) then
    raise exception 'This time is on an invoice. Ask an administrator to change it.' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and (
    new.entity <> 'TimeLog'
    or coalesce(new.payload ->> 'invoice_id', '') <> ''
    or coalesce((new.payload ->> 'already_invoiced')::boolean, false)
  ) then
    raise exception 'Only an administrator can mark time as invoiced.' using errcode = '42501';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.enforce_time_log_invoice_rules() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_time_log_invoice_rules on public.agency_records;
create trigger agency_records_enforce_time_log_invoice_rules
before insert or update or delete on public.agency_records
for each row
execute function public.enforce_time_log_invoice_rules();

-- A cancelled invoice releases its time, or hands it to the invoice that replaced
-- it; a deleted invoice releases its time. Runs as the database, after the
-- invoice change was allowed.
create or replace function public.release_invoiced_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  replacement text;
begin
  if tg_op = 'DELETE' then
    if old.entity = 'Invoice' then
      update public.agency_records
      set payload = payload - 'invoice_id'
      where entity = 'TimeLog' and payload ->> 'invoice_id' = old.record_id;
    end if;
    return old;
  end if;

  if new.entity <> 'Invoice' or new.payload ->> 'status' is distinct from 'cancelled'
    or old.payload ->> 'status' = 'cancelled'
  then
    return new;
  end if;

  replacement := nullif(new.payload ->> 'replaced_by_invoice_id', '');
  if replacement is not null and exists (
    select 1 from public.agency_records where entity = 'Invoice' and record_id = replacement
  ) then
    update public.agency_records
    set payload = jsonb_set(payload, '{invoice_id}', to_jsonb(replacement))
    where entity = 'TimeLog' and payload ->> 'invoice_id' = new.record_id;
  else
    update public.agency_records
    set payload = payload - 'invoice_id'
    where entity = 'TimeLog' and payload ->> 'invoice_id' = new.record_id;
  end if;
  return new;
end;
$$;

revoke all on function public.release_invoiced_time() from public, anon, authenticated;

drop trigger if exists agency_records_release_invoiced_time on public.agency_records;
create trigger agency_records_release_invoiced_time
after update or delete on public.agency_records
for each row
execute function public.release_invoiced_time();

-- ---------------------------------------------------------------------------
-- 4. Change time on every update (the app checks it before saving)
-- ---------------------------------------------------------------------------

create or replace function public.touch_agency_record()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- clock_timestamp: two updates in one transaction still get different times.
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function public.touch_agency_record() from public, anon, authenticated;

drop trigger if exists agency_records_touch_updated_at on public.agency_records;
create trigger agency_records_touch_updated_at
before update on public.agency_records
for each row
execute function public.touch_agency_record();
