-- Client decisions only hold while they are true.
--
--   * A client approval is cleared when the post leaves approved, scheduled or
--     published for any other stage (reopened, sent back to revisions, moved back
--     into production). A change request is cleared when the agency approves the
--     post itself. Sending a post to the client again still clears any decision.
--     In every case the client's comment is kept as client_previous_comment, and
--     approval history entries are untouched.
--   * The decision fields (and client_previous_comment) cannot be set or edited by
--     anyone signed in, admins included. Only respond_to_portal_post sets them, and
--     only the trigger below clears them.
--   * Existing posts whose decision no longer matches their stage are cleaned up.
--   * Unchanged: every policy, and every other trigger rule.
--
-- Requires 20261229000000_client_approved_changes.sql.

-- ---------------------------------------------------------------------------
-- 1. When a decision is cleared (replaces the 20261229000000 version; the trigger
--    agency_records_reset_client_decision_on_resubmit already calls it)
-- ---------------------------------------------------------------------------

create or replace function public.reset_client_decision_on_resubmit()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  new_stage text;
  old_stage text;
  new_final boolean;
  decision text := nullif(new.payload ->> 'client_decision', '');
begin
  if new.entity <> 'SocialPost' or decision is null or public.is_portal_post_response() then
    return new;
  end if;

  new_stage := public.social_post_stage(new.payload);
  new_final := new_stage in ('approved', 'scheduled', 'published') or new.payload ->> 'status' = 'published';
  if tg_op = 'UPDATE' and old.entity = 'SocialPost' then
    old_stage := public.social_post_stage(old.payload);
  end if;

  if not (
    -- Sent to the client again.
    (new_stage = 'client_approval' and old_stage is distinct from 'client_approval')
    -- A client approval only holds while the post is approved, scheduled or published.
    or (decision = 'approved' and not new_final)
    -- A change request no longer applies once the agency approves the post itself.
    or (decision = 'changes_requested' and new_final)
  ) then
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

-- ---------------------------------------------------------------------------
-- 2. SocialPost rules (restated from 20261229000000; the decision check now
--    applies to admins too)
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
-- 3. Clean up existing posts whose decision no longer matches their stage.
--    The update itself changes nothing: the trigger in section 1 clears the
--    decision and keeps the comment, and the portal copy follows.
-- ---------------------------------------------------------------------------

do $$
declare
  cleaned integer;
begin
  update public.agency_records
  set payload = payload
  where entity = 'SocialPost'
    and (
      (payload ->> 'client_decision' = 'approved'
        and public.social_post_stage(payload) not in ('approved', 'scheduled', 'published')
        and coalesce(payload ->> 'status', '') <> 'published')
      or (payload ->> 'client_decision' = 'changes_requested'
        and (public.social_post_stage(payload) in ('approved', 'scheduled', 'published')
          or payload ->> 'status' = 'published'))
    );
  get diagnostics cleaned = row_count;
  raise notice 'Cleared out-of-date client decisions on % post(s).', cleaned;
end;
$$;
