-- Client-approved posts: changes go back to the client.
--
--   * A post the client approved (client_decision = 'approved', stage approved or
--     scheduled) cannot have anything the client sees changed (title, caption,
--     hashtags, platforms, format, publish date or time, cover image, media) unless
--     the same change sends it back to client_approval. This applies to admins too.
--     Media on such a post cannot be added, changed or removed until it is sent back.
--   * Sending a post to the client again (entering client_approval) clears the
--     previous decision and keeps the earlier comment as client_previous_comment.
--     Approval history entries stay as they are.
--   * Published posts are not sent back: their PortalPost keeps the version the
--     client approved (only its stage is kept up to date).
--   * The portal copy now includes the cover image, shows it when there is no other
--     media, and counts it in the version check. Existing PortalPosts are rebuilt.
--   * Unchanged: every policy, and every other trigger rule.
--
-- Requires 20261228100000_portal_posts.sql.

-- ---------------------------------------------------------------------------
-- 1. What the client sees, from any version of the post
-- ---------------------------------------------------------------------------

-- The client-visible fields stored on the post itself (no media). Needs no access to
-- other records, so the post rule below can use it as the signed-in user.
create or replace function public.portal_post_fields(post jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'title', coalesce(post ->> 'title', ''),
    'caption', coalesce(post ->> 'caption', ''),
    'hashtags', coalesce(nullif(post ->> 'hashtag_groups', ''), post ->> 'hashtags', ''),
    'platforms', (
      select coalesce(jsonb_agg(distinct value), '[]'::jsonb)
      from (
        select post ->> 'platform' as value
        union all
        select jsonb_array_elements_text(
          case when jsonb_typeof(post -> 'also_publish_on') = 'array'
            then post -> 'also_publish_on' else '[]'::jsonb end
        )
      ) platforms
      where nullif(value, '') is not null
    ),
    'content_format', coalesce(post ->> 'content_format', ''),
    'publish_date', coalesce(post ->> 'publish_date', ''),
    'publish_time', coalesce(post ->> 'publish_time', ''),
    -- New in this migration.
    'cover_image', coalesce(post ->> 'cover_image_url', '')
  );
$$;

-- Everything the client sees: the post's fields plus its media, with the cover image
-- as the preview when there is no other media.
create or replace function public.portal_post_content_from(post jsonb, target_post_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with media as (
    select coalesce(jsonb_agg(jsonb_build_object(
        'url', asset.payload ->> 'file_url',
        'type', coalesce(asset.payload ->> 'asset_type', 'image'),
        'name', coalesce(asset.payload ->> 'file_name', '')
      ) order by asset.created_at, asset.record_id), '[]'::jsonb) as items
    from public.agency_records asset
    where asset.entity = 'MediaAsset'
      and asset.payload ->> 'post_id' = target_post_id
      and nullif(asset.payload ->> 'file_url', '') is not null
  )
  select public.portal_post_fields(post) || jsonb_build_object(
    'media', case
      when jsonb_array_length(media.items) = 0 and nullif(post ->> 'cover_image_url', '') is not null
        then jsonb_build_array(jsonb_build_object('url', post ->> 'cover_image_url', 'type', 'image', 'name', 'Cover image'))
      else media.items
    end
  )
  from media;
$$;

revoke all on function public.portal_post_content_from(jsonb, text) from public, anon, authenticated;

-- Same signature as before (respond_to_portal_post uses it for the version check).
create or replace function public.portal_post_content(target_post_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.portal_post_content_from(post.payload, post.record_id)
  from public.agency_records post
  where post.entity = 'SocialPost'
    and post.record_id = target_post_id;
$$;

revoke all on function public.portal_post_content(text) from public, anon, authenticated;

-- Approved by the client and not yet published.
create or replace function public.is_client_approved_post(post jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(post ->> 'client_decision', '') = 'approved'
    and public.social_post_stage(post) in ('approved', 'scheduled')
    and coalesce(post ->> 'status', '') <> 'published';
$$;

-- ---------------------------------------------------------------------------
-- 2. The portal copy (replaces the 20261228100000 version)
-- ---------------------------------------------------------------------------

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

  -- New in this migration: a published post keeps the version the client approved.
  if public.social_post_stage(post.payload) = 'published' or post.payload ->> 'status' = 'published' then
    update public.agency_records
    set payload = payload || jsonb_build_object('stage', 'approved'),
        updated_at = now()
    where entity = 'PortalPost'
      and record_id = post.record_id
      and payload ->> 'stage' is distinct from 'approved';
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
    -- New in this migration.
    'client_previous_comment', coalesce(post.payload ->> 'client_previous_comment', ''),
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

-- ---------------------------------------------------------------------------
-- 3. Sending a post to the client again clears the previous decision
-- ---------------------------------------------------------------------------

create or replace function public.reset_client_decision_on_resubmit()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.entity <> 'SocialPost'
    or public.social_post_stage(new.payload) <> 'client_approval'
    or nullif(new.payload ->> 'client_decision', '') is null
    or (tg_op = 'UPDATE' and old.entity = 'SocialPost' and public.social_post_stage(old.payload) = 'client_approval')
  then
    return new;
  end if;

  new.payload := (new.payload
      - 'client_decision' - 'client_decision_comment' - 'client_decided_at'
      - 'client_decided_by' - 'client_decided_by_name')
    || jsonb_build_object(
      'client_previous_comment',
      coalesce(nullif(new.payload ->> 'client_decision_comment', ''), new.payload ->> 'client_previous_comment', '')
    );
  return new;
end;
$$;

revoke all on function public.reset_client_decision_on_resubmit() from public, anon, authenticated;

drop trigger if exists agency_records_reset_client_decision_on_resubmit on public.agency_records;
-- Named to run after agency_records_enforce_social_post_approval_rules (before
-- triggers run in name order), so the rules see the change the user actually made.
create trigger agency_records_reset_client_decision_on_resubmit
before insert or update on public.agency_records
for each row
execute function public.reset_client_decision_on_resubmit();

-- ---------------------------------------------------------------------------
-- 4. SocialPost rules (restated from 20261228100000; one addition for admins)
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

  if public.is_portal_post_response() then
    return new;
  end if;

  if auth.uid() is null then
    return new;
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

  if tg_op = 'UPDATE' and new.entity is distinct from old.entity then
    raise exception 'Only an administrator can change the record type of a post.' using errcode = '42501';
  end if;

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

-- ---------------------------------------------------------------------------
-- 5. Media on a client-approved post waits until it is sent back (admins included)
-- ---------------------------------------------------------------------------

create or replace function public.enforce_client_approved_media()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  touched_posts text[] := array[]::text[];
begin
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.entity = 'MediaAsset' then
    touched_posts := touched_posts || (new.payload ->> 'post_id');
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.entity = 'MediaAsset' then
    touched_posts := touched_posts || (old.payload ->> 'post_id');
  end if;

  if exists (
    select 1
    from public.agency_records post
    where post.entity = 'SocialPost'
      and post.record_id = any(touched_posts)
      and public.is_client_approved_post(post.payload)
  ) then
    raise exception 'The client approved this post. Send it back to the client before changing its media.' using errcode = '42501';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.enforce_client_approved_media() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_client_approved_media on public.agency_records;
create trigger agency_records_enforce_client_approved_media
before insert or update or delete on public.agency_records
for each row
execute function public.enforce_client_approved_media();

-- ---------------------------------------------------------------------------
-- 6. Rebuild existing portal copies in the new shape
-- ---------------------------------------------------------------------------

do $$
declare
  existing record;
begin
  for existing in
    select record_id from public.agency_records where entity = 'PortalPost'
  loop
    perform public.refresh_portal_post(existing.record_id);
  end loop;
end;
$$;
