-- Lock approved and scheduled posts for staff, protect their media, and stop staff
-- from reaching a client through a post they create or join.
--
--   * Approved or scheduled post: staff cannot change its title, caption, hashtags,
--     platform, also_publish_on, content_format or cover image, and cannot move it
--     to another stage. Internal notes stay editable. Message:
--     "This post is approved. Ask an admin to reopen it." (or "scheduled").
--   * Revisions: staff may move a post from revisions back to writing or design only.
--     Admins reopen an approved or scheduled post by moving it to revisions.
--   * Media (MediaAsset) on an approved, scheduled or published post: adding or
--     changing it is admin-only. Deleting any record is already admin-only
--     (agency_records_admin_delete), so removing media needs no new rule.
--   * Clients: staff can create a post only for a client they can already read,
--     cannot change a post's client, and cannot add themselves to a post for a
--     client they cannot already read. The post being written never counts as the
--     reason they can read the client.
--   * Unchanged: every policy (customer, Task, TimeLog, financial, planning, delete)
--     and the rules from 20261225000000 (only admins approve, reject, schedule or
--     publish; only admins change a published post). Only trigger functions change.
--
-- Requires 20261225000000_content_post_rules.sql.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Can the signed-in user read this client without counting the given post?
-- Same routes as the Client read policy: admin, assigned to the client, or assigned
-- to ANOTHER post for that client.
create or replace function public.can_read_client_without_post(target_client_id text, excluded_post_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and nullif(target_client_id, '') is not null
    and (
      public.is_agency_admin()
      or public.is_agency_resource_assigned('Client', target_client_id, auth.uid())
      or exists (
        select 1
        from public.agency_records post
        where post.entity = 'SocialPost'
          and post.record_id <> coalesce(excluded_post_id, '')
          and post.payload ->> 'client_id' = target_client_id
          and auth.uid()::text in (
            coalesce(post.payload ->> 'assigned_copywriter', ''),
            coalesce(post.payload ->> 'assigned_designer', ''),
            coalesce(post.payload ->> 'account_manager', ''),
            coalesce(post.payload ->> 'assigned_to', '')
          )
      )
    );
$$;

revoke all on function public.can_read_client_without_post(text, text) from public, anon;
grant execute on function public.can_read_client_without_post(text, text) to authenticated;

-- Is the signed-in user named on this post in any assignee field?
create or replace function public.is_self_on_post(post jsonb)
returns boolean
language sql
stable
set search_path = public
as $$
  select auth.uid() is not null
    and auth.uid()::text in (
      coalesce(post ->> 'assigned_copywriter', ''),
      coalesce(post ->> 'assigned_designer', ''),
      coalesce(post ->> 'account_manager', ''),
      coalesce(post ->> 'assigned_to', '')
    );
$$;

-- A field's value, treating missing, null, "" and [] as the same "empty".
-- Stops the app's empty defaults from looking like edits.
create or replace function public.social_post_field(post jsonb, field text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when post -> field is null
      or post -> field in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)
    then null
    else post -> field
  end;
$$;

-- ---------------------------------------------------------------------------
-- SocialPost rules (replaces the 20261225000000 version; earlier checks kept)
-- ---------------------------------------------------------------------------

create or replace function public.enforce_social_post_approval_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  staff_stages constant text[] := array['planned', 'writing', 'design', 'internal_review', 'client_approval'];
  staff_statuses constant text[] := array['draft', 'internal_review', 'client_review'];
  -- New in this migration: fields staff cannot change on an approved or scheduled post.
  locked_fields constant text[] := array[
    'title', 'caption', 'hashtags', 'hashtag_groups', 'platform',
    'also_publish_on', 'content_format', 'cover_image_url'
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

    -- New in this migration: approved and scheduled posts are locked for staff.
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

    -- New in this migration: from revisions, staff go back to writing or design only.
    if old_stage = 'revisions' and new_stage is distinct from old_stage
      and new_stage not in ('writing', 'design')
    then
      raise exception 'A post in revisions can only go back to writing or design.' using errcode = '42501';
    end if;

    -- New in this migration: the client cannot change.
    if (new.payload ->> 'client_id') is distinct from (old.payload ->> 'client_id') then
      raise exception 'Only an administrator can change a post''s client.' using errcode = '42501';
    end if;

    -- New in this migration: joining a post needs existing access to its client.
    if public.is_self_on_post(new.payload)
      and not public.is_self_on_post(old.payload)
      and not public.can_read_client_without_post(new.payload ->> 'client_id', new.record_id)
    then
      raise exception 'You can only assign yourself to posts for clients you already work with.' using errcode = '42501';
    end if;
  else
    -- New in this migration: a new post needs existing access to its client.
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

-- The trigger from 20261225000000 already calls this function; nothing to recreate.
revoke all on function public.enforce_social_post_approval_rules() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- MediaAsset: locked with its post
-- ---------------------------------------------------------------------------

-- Is the post approved, scheduled or published?
create or replace function public.is_locked_social_post(target_post_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.agency_records post
    where post.entity = 'SocialPost'
      and post.record_id = target_post_id
      and (
        public.social_post_stage(post.payload) in ('approved', 'scheduled', 'published')
        or post.payload ->> 'status' = 'published'
      )
  );
$$;

revoke all on function public.is_locked_social_post(text) from public, anon;
grant execute on function public.is_locked_social_post(text) to authenticated;

create or replace function public.enforce_media_asset_post_lock()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.entity <> 'MediaAsset' and (tg_op = 'INSERT' or old.entity <> 'MediaAsset') then
    return new;
  end if;

  if auth.uid() is null or public.is_agency_admin() then
    return new;
  end if;

  -- Check the post the media belongs to now and, on update, the one it belonged to,
  -- so media cannot be moved onto or off a locked post.
  if (new.entity = 'MediaAsset' and public.is_locked_social_post(new.payload ->> 'post_id'))
    or (tg_op = 'UPDATE' and old.entity = 'MediaAsset' and public.is_locked_social_post(old.payload ->> 'post_id'))
  then
    raise exception 'Only an administrator can change the media of an approved, scheduled or published post.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_media_asset_post_lock on public.agency_records;
-- Fires on every row so media cannot escape the rule by having its entity changed.
create trigger agency_records_enforce_media_asset_post_lock
before insert or update on public.agency_records
for each row
execute function public.enforce_media_asset_post_lock();

revoke all on function public.enforce_media_asset_post_lock() from public, anon, authenticated;
