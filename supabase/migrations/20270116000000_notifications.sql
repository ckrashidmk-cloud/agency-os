-- Notifications inside the app: each person sees what needs them.
--
--   * notifications: one row per person per thing that needs them. Only the
--     database creates them (the trigger below, running as the table owner).
--     People read only their own and change only read_at. Nobody signed in can
--     add or delete one, and visitors who are not signed in reach nothing.
--   * notification_settings: the types each person switched off. Own row only.
--   * agency_records_notify: after a save of a Task, SocialPost, JobRequest,
--     JobDelivery, Lead or Payslip. Its whole body is wrapped: if making a
--     notification fails, a warning is logged and the save still goes through.
--     The person who made the change is never notified. Inactive people, and
--     people who switched the type off, get nothing. The same type for the same
--     record within 10 minutes, still unread, is joined into one (count goes up).
--   * Texts hold names and titles only: never salaries, invoice or quote amounts,
--     or lead values. Customers are only told about their own client. A quote's
--     decline reason is shown to admins only.
--   * my_notifications / open_notification run as the signed-in person, so their
--     usual access rules decide whether a notification still opens: one for a
--     record they can no longer see is shown as no longer available.
--   * Read notifications older than 60 days are deleted as people use them.
--   * Unchanged: every agency_records policy and every other trigger.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  record_entity text not null,
  record_id text not null,
  link text not null default '',
  title text not null,
  body text not null default '',
  actor_id uuid,
  repeat_count integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists notifications_recipient_latest
  on public.notifications (recipient_id, updated_at desc);
create index if not exists notifications_recipient_unread
  on public.notifications (recipient_id) where read_at is null;
create index if not exists notifications_join_repeats
  on public.notifications (recipient_id, kind, record_entity, record_id) where read_at is null;

alter table public.notifications enable row level security;

revoke all on public.notifications from public, anon, authenticated;
grant select on public.notifications to authenticated;
-- Read or unread is the only thing a person can change.
grant update (read_at) on public.notifications to authenticated;

drop policy if exists notifications_read_own on public.notifications;
create policy notifications_read_own
  on public.notifications for select to authenticated
  using (recipient_id = auth.uid());

drop policy if exists notifications_mark_own on public.notifications;
create policy notifications_mark_own
  on public.notifications for update to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

create table if not exists public.notification_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  off_kinds text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.notification_settings enable row level security;

revoke all on public.notification_settings from public, anon, authenticated;
grant select, insert, update (user_id, off_kinds, updated_at) on public.notification_settings to authenticated;

drop policy if exists notification_settings_read_own on public.notification_settings;
create policy notification_settings_read_own
  on public.notification_settings for select to authenticated
  using (user_id = auth.uid());

drop policy if exists notification_settings_insert_own on public.notification_settings;
create policy notification_settings_insert_own
  on public.notification_settings for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists notification_settings_update_own on public.notification_settings;
create policy notification_settings_update_own
  on public.notification_settings for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 2. Making one notification
-- ---------------------------------------------------------------------------

create or replace function public.notify_person(
  recipient uuid,
  notification_kind text,
  target_entity text,
  target_id text,
  target_link text,
  notification_title text,
  notification_body text,
  actor uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  joined uuid;
begin
  -- Nobody, oneself, an inactive account, or a type switched off: nothing.
  if recipient is null or target_id is null or target_id = '' then return; end if;
  if actor is not null and recipient = actor then return; end if;
  if not exists (select 1 from public.agency_profiles p where p.id = recipient and p.status = 'active') then
    return;
  end if;
  if exists (
    select 1 from public.notification_settings s
    where s.user_id = recipient and notification_kind = any (s.off_kinds)
  ) then
    return;
  end if;

  -- The same thing again within 10 minutes, still unread: one notification.
  update public.notifications n
  set repeat_count = n.repeat_count + 1,
      title = left(notification_title, 200),
      body = left(coalesce(notification_body, ''), 500),
      link = coalesce(target_link, ''),
      actor_id = actor,
      updated_at = now()
  where n.id = (
    select n2.id from public.notifications n2
    where n2.recipient_id = recipient
      and n2.kind = notification_kind
      and n2.record_entity = target_entity
      and n2.record_id = target_id
      and n2.read_at is null
      and n2.updated_at > now() - interval '10 minutes'
    order by n2.updated_at desc
    limit 1
  )
  returning n.id into joined;

  if joined is null then
    insert into public.notifications (recipient_id, kind, record_entity, record_id, link, title, body, actor_id)
    values (recipient, notification_kind, target_entity, target_id, coalesce(target_link, ''),
            left(notification_title, 200), left(coalesce(notification_body, ''), 500), actor);
  end if;

  -- Read notifications older than 60 days are removed.
  delete from public.notifications
  where recipient_id = recipient and read_at is not null and read_at < now() - interval '60 days';
end;
$$;

revoke all on function public.notify_person(uuid, text, text, text, text, text, text, uuid) from public, anon, authenticated;

-- Everyone in a group: active admins, or a client's active customers.
create or replace function public.notification_admins()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.id from public.agency_profiles p where p.role = 'admin' and p.status = 'active';
$$;

create or replace function public.notification_customers(target_client_id text)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.id from public.agency_profiles p
  where p.role = 'customer' and p.status = 'active'
    and target_client_id is not null and p.client_record_id = target_client_id;
$$;

revoke all on function public.notification_admins() from public, anon, authenticated;
revoke all on function public.notification_customers(text) from public, anon, authenticated;

-- A text id from a payload field, or null.
create or replace function public.notification_uuid(value text)
returns uuid
language plpgsql
immutable
as $$
begin
  if value is null or value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return value::uuid;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. What needs whom (after each save)
-- ---------------------------------------------------------------------------

create or replace function public.agency_records_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  p jsonb := new.payload;
  o jsonb := case when tg_op = 'UPDATE' then old.payload else '{}'::jsonb end;
  is_insert boolean := tg_op = 'INSERT';
  title_text text;
  client_name text;
  person uuid;
  new_people uuid[];
  old_people uuid[];
  month_label text;
  new_stage text;
  old_stage text;
begin
  begin
    -- Tasks -----------------------------------------------------------------
    if new.entity = 'Task' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A task');
      person := public.notification_uuid(p ->> 'assigned_to');

      if person is not null and (is_insert or coalesce(o ->> 'assigned_to', '') <> coalesce(p ->> 'assigned_to', '')) then
        perform public.notify_person(person, 'task_assigned', 'Task', new.record_id, '/tasks?task=' || new.record_id,
          'Task assigned to you: ' || title_text, '', actor);
      elsif person is not null and not is_insert then
        if coalesce(o ->> 'deadline', '') <> coalesce(p ->> 'deadline', '') then
          perform public.notify_person(person, 'task_due_changed', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Due date changed: ' || title_text,
            case when coalesce(p ->> 'deadline', '') = '' then 'No due date now.' else 'Now due ' || left(p ->> 'deadline', 10) || '.' end, actor);
        end if;
        if coalesce(o ->> 'priority', '') <> coalesce(p ->> 'priority', '') then
          perform public.notify_person(person, 'task_priority_changed', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Priority changed: ' || title_text, 'Now ' || coalesce(nullif(p ->> 'priority', ''), 'none') || '.', actor);
        end if;
      end if;

      -- Moved to Review (or a new reviewer while in Review).
      if p ->> 'status' = 'review'
        and (is_insert or coalesce(o ->> 'status', '') <> 'review' or coalesce(o ->> 'reviewer_id', '') <> coalesce(p ->> 'reviewer_id', ''))
      then
        person := public.notification_uuid(p ->> 'reviewer_id');
        if person is not null then
          perform public.notify_person(person, 'review_requested', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Please review: ' || title_text, '', actor);
        end if;
        if is_insert or coalesce(o ->> 'status', '') <> 'review' then
          for person in select * from public.notification_admins() loop
            -- The reviewer already has "Please review".
            if person is distinct from public.notification_uuid(p ->> 'reviewer_id') then
              perform public.notify_person(person, 'task_ready_for_review', 'Task', new.record_id, '/tasks?task=' || new.record_id,
                'Ready for review: ' || title_text, '', actor);
            end if;
          end loop;
        end if;
      end if;

      -- Sent back from Review.
      if not is_insert and o ->> 'status' = 'review' and p ->> 'status' in ('todo', 'in_progress', 'blocked') then
        person := public.notification_uuid(p ->> 'assigned_to');
        if person is not null then
          perform public.notify_person(person, 'task_sent_back', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Sent back to you: ' || title_text, 'It needs more work.', actor);
        end if;
      end if;

    -- Posts -------------------------------------------------------------------
    elsif new.entity = 'SocialPost' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A post');

      -- Staff put on a post (copywriter, designer, account manager or assignee).
      select coalesce(array_agg(distinct x), '{}') into new_people
      from (select public.notification_uuid(p ->> f) as x from unnest(array['assigned_copywriter', 'assigned_designer', 'account_manager', 'assigned_to']) f) s
      where x is not null;
      select coalesce(array_agg(distinct x), '{}') into old_people
      from (select public.notification_uuid(o ->> f) as x from unnest(array['assigned_copywriter', 'assigned_designer', 'account_manager', 'assigned_to']) f) s
      where x is not null;
      foreach person in array new_people loop
        if not (person = any (old_people)) then
          perform public.notify_person(person, 'post_assigned', 'SocialPost', new.record_id, '/content-calendar?post=' || new.record_id,
            'Post assigned to you: ' || title_text, '', actor);
        end if;
      end loop;

      -- The client answered (only respond_to_portal_post sets client_decision).
      if coalesce(p ->> 'client_decision', '') in ('approved', 'changes_requested')
        and coalesce(o ->> 'client_decision', '') <> coalesce(p ->> 'client_decision', '')
      then
        select coalesce(nullif(c.payload ->> 'company_name', ''), 'The client') into client_name
        from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
        client_name := coalesce(client_name, 'The client');
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person,
            case when p ->> 'client_decision' = 'approved' then 'client_approved_post' else 'client_requested_changes' end,
            'SocialPost', new.record_id, '/content-calendar?post=' || new.record_id,
            client_name || case when p ->> 'client_decision' = 'approved' then ' approved a post: ' else ' asked for changes: ' end || title_text,
            case when p ->> 'client_decision' = 'changes_requested' then left(coalesce(p ->> 'client_decision_comment', ''), 300) else '' end,
            actor);
        end loop;
      end if;

      -- Sent to the client for approval: a first time, or again after their comment.
      new_stage := public.social_post_stage(p);
      old_stage := case when is_insert then '' else public.social_post_stage(o) end;
      if new_stage = 'client_approval' and old_stage is distinct from 'client_approval' then
        for person in select * from public.notification_customers(p ->> 'client_id') loop
          if coalesce(o ->> 'client_decision', '') = 'changes_requested' or coalesce(p ->> 'client_previous_comment', '') <> '' then
            perform public.notify_person(person, 'portal_post_updated', 'PortalPost', new.record_id, '/portal/content?post=' || new.record_id,
              'A post was updated after your comment: ' || title_text, 'Please take another look.', actor);
          else
            perform public.notify_person(person, 'portal_post_waiting', 'PortalPost', new.record_id, '/portal/content?post=' || new.record_id,
              'A post is waiting for your approval: ' || title_text, '', actor);
          end if;
        end loop;
      end if;

    -- Client requests and quotes ----------------------------------------------
    elsif new.entity = 'JobRequest' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A request');
      select coalesce(nullif(c.payload ->> 'company_name', ''), 'A client') into client_name
      from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
      client_name := coalesce(client_name, 'A client');

      -- A new request (not a draft).
      if coalesce(p ->> 'status', 'draft') <> 'draft' and (is_insert or coalesce(o ->> 'status', 'draft') = 'draft') then
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person, 'client_request', 'JobRequest', new.record_id, '/projects?request=' || new.record_id,
            'New request from ' || client_name || ': ' || title_text, '', actor);
        end loop;
      end if;

      -- A quote is sent (no amount in the text).
      if p ->> 'status' = 'quoted' and coalesce(p ->> 'quote_sent_at', '') <> ''
        and (is_insert or coalesce(o ->> 'status', '') <> 'quoted' or coalesce(o ->> 'quote_sent_at', '') <> coalesce(p ->> 'quote_sent_at', ''))
        and coalesce(p ->> 'quote_decision', 'pending') = 'pending'
      then
        for person in select * from public.notification_customers(p ->> 'client_id') loop
          perform public.notify_person(person, 'quote_ready', 'JobRequest', new.record_id, '/portal/jobs/' || new.record_id,
            'Your quote is ready: ' || title_text, 'Open the request to accept or decline it.', actor);
        end loop;
      end if;

      -- The customer accepted or declined it. The reason goes to admins only.
      if coalesce(p ->> 'quote_decision', '') in ('accepted', 'declined')
        and coalesce(o ->> 'quote_decision', 'pending') <> coalesce(p ->> 'quote_decision', '')
      then
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person,
            case when p ->> 'quote_decision' = 'accepted' then 'quote_accepted' else 'quote_declined' end,
            'JobRequest', new.record_id, '/projects?request=' || new.record_id,
            client_name || case when p ->> 'quote_decision' = 'accepted' then ' accepted the quote: ' else ' declined the quote: ' end || title_text,
            case when p ->> 'quote_decision' = 'declined' then left(coalesce(p ->> 'quote_decline_reason', ''), 300) else '' end,
            actor);
        end loop;
      end if;

    -- Work delivered ----------------------------------------------------------
    elsif new.entity = 'JobDelivery' and is_insert then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'New work');
      for person in select * from public.notification_customers(p ->> 'client_id') loop
        perform public.notify_person(person, 'work_delivered', 'JobRequest', p ->> 'job_id', '/portal/jobs/' || coalesce(p ->> 'job_id', ''),
          'Work delivered: ' || title_text, '', actor);
      end loop;

    -- Leads (never the value) ---------------------------------------------------
    elsif new.entity = 'Lead' then
      person := public.notification_uuid(p ->> 'owner_id');
      if person is not null and (is_insert or coalesce(o ->> 'owner_id', '') <> coalesce(p ->> 'owner_id', '')) then
        perform public.notify_person(person, 'lead_assigned', 'Lead', new.record_id, '/leads?lead=' || new.record_id,
          'Lead assigned to you: ' || coalesce(nullif(trim(p ->> 'name'), ''), nullif(trim(p ->> 'company'), ''), 'a lead'), '', actor);
      end if;

    -- Payslips (never the amount) -----------------------------------------------
    elsif new.entity = 'Payslip' then
      person := public.notification_uuid(p ->> 'user_id');
      if person is not null
        and coalesce(p ->> 'status', 'draft') <> 'draft'
        and (is_insert or coalesce(o ->> 'status', 'draft') = 'draft')
      then
        month_label := case when coalesce(p ->> 'month', '') ~ '^\d{4}-\d{2}'
          then to_char(to_date(left(p ->> 'month', 7) || '-01', 'YYYY-MM-DD'), 'FMMonth YYYY') else 'this month' end;
        perform public.notify_person(person, 'payslip_ready', 'Payslip', new.record_id, '/payroll',
          'Your payslip for ' || month_label || ' is ready', '', actor);
      end if;
    end if;
  exception when others then
    -- A notification must never stop the save.
    raise warning 'Notification skipped for % %: %', new.entity, new.record_id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.agency_records_notify() from public, anon, authenticated;

drop trigger if exists agency_records_notify on public.agency_records;
create trigger agency_records_notify
after insert or update on public.agency_records
for each row
when (new.entity in ('Task', 'SocialPost', 'JobRequest', 'JobDelivery', 'Lead', 'Payslip'))
execute function public.agency_records_notify();

-- ---------------------------------------------------------------------------
-- 4. Reading and opening (as the signed-in person: their own access rules)
-- ---------------------------------------------------------------------------

-- The latest 30 (or unread only), each with whether its record is still open to them.
create or replace function public.my_notifications(unread_only boolean default false)
returns table (
  id uuid, kind text, record_entity text, record_id text, link text, title text, body text,
  repeat_count integer, created_at timestamptz, updated_at timestamptz, read_at timestamptz, available boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  select n.id, n.kind, n.record_entity, n.record_id, n.link, n.title, n.body,
         n.repeat_count, n.created_at, n.updated_at, n.read_at,
         exists (select 1 from public.agency_records r where r.entity = n.record_entity and r.record_id = n.record_id) as available
  from public.notifications n
  where n.recipient_id = auth.uid()
    and (not coalesce(unread_only, false) or n.read_at is null)
  order by n.updated_at desc
  limit 30;
$$;

-- Marks it read and returns where to go, or null when the record is no longer open to them.
create or replace function public.open_notification(target_notification uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  found record;
begin
  select n.id, n.link, n.record_entity, n.record_id into found
  from public.notifications n
  where n.id = target_notification and n.recipient_id = auth.uid();
  if found.id is null then
    return null;
  end if;
  update public.notifications set read_at = coalesce(read_at, now()) where id = found.id;
  if not exists (select 1 from public.agency_records r where r.entity = found.record_entity and r.record_id = found.record_id) then
    return null;
  end if;
  return found.link;
end;
$$;

revoke all on function public.my_notifications(boolean) from public, anon;
revoke all on function public.open_notification(uuid) from public, anon;
grant execute on function public.my_notifications(boolean) to authenticated;
grant execute on function public.open_notification(uuid) to authenticated;
