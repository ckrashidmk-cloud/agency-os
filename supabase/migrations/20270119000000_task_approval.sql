-- Task approval: who may move a task to Done, send it back, or reopen it, and a
-- permanent record of every stage change.
--
--   * Approvers of a task: its Reviewer, the assignee's reporting manager, or any
--     admin. Staff never approve a task assigned to them, even when they are also
--     its Reviewer or someone's manager. A task with no Reviewer and no manager is
--     approved by an admin.
--   * Staff (not admins):
--       - cannot create a task as Done;
--       - move a task to Done only from Review, and only as an approver;
--       - reopen a Done task only as an approver;
--       - move a task out of Review only as its assignee (taking it back) or as an
--         approver; an approver sending it back must give a reason;
--       - while a task is in Review, change its assignee or Reviewer only as an
--         approver, so nobody swaps in a friendly reviewer at the last moment.
--   * Admins may make any move. An admin finishing a task assigned to themselves is
--     recorded as "Finished by admin, no separate review".
--   * The reason travels in the saved task as `stage_note`. This trigger takes it
--     out, writes it to the record of the change and, for a send-back, keeps it on
--     the task as review_note / review_note_by / review_note_at so the assignee sees
--     it. review_note is cleared once the task is Done.
--   * task_stage_events: one row per stage change (and per new task): task, person,
--     their role, time, previous and new stage, note. Only this trigger writes it.
--     Nobody, admins included, can change or delete a row. Staff read the rows of
--     the tasks they can already read; customers read none.
--   * Unchanged: every existing task, policy and trigger. Tasks already Done stay
--     Done. No new read access: approvers already read the tasks they approve.
--
-- Requires 20270116000000_notifications.sql (notification_uuid).

-- ---------------------------------------------------------------------------
-- 1. Stage history
-- ---------------------------------------------------------------------------

create table if not exists public.task_stage_events (
  id bigint generated always as identity primary key,
  task_id text not null,
  actor_id uuid,
  -- admin, reviewer, manager, assignee, staff, or system (a server job).
  actor_role text not null,
  from_status text,
  to_status text not null,
  note text not null default '',
  -- An admin moved it in a way staff could not (for example straight to Done).
  admin_override boolean not null default false,
  -- An admin finished their own task, with nobody else checking it.
  self_finished boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists task_stage_events_task_idx on public.task_stage_events (task_id, created_at);

alter table public.task_stage_events enable row level security;

revoke all on public.task_stage_events from anon, authenticated;
grant select on public.task_stage_events to authenticated;

drop policy if exists task_stage_events_read on public.task_stage_events;
-- The subquery runs under the reader's own access rules, so a staff member sees
-- the history of exactly the tasks they can open.
create policy task_stage_events_read
  on public.task_stage_events for select to authenticated
  using (
    public.is_active_agency_staff()
    and exists (
      select 1 from public.agency_records task
      where task.entity = 'Task' and task.record_id = task_stage_events.task_id
    )
  );

create or replace function public.prevent_task_stage_event_changes()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Task history cannot be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists task_stage_events_read_only on public.task_stage_events;
create trigger task_stage_events_read_only
before update or delete on public.task_stage_events
for each row
execute function public.prevent_task_stage_event_changes();

revoke all on function public.prevent_task_stage_event_changes() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Who may approve
-- ---------------------------------------------------------------------------

-- May the signed-in user approve (or send back, or reopen) a task with this payload?
create or replace function public.can_approve_task(task_payload jsonb)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  assignee uuid := public.notification_uuid(task_payload ->> 'assigned_to');
  reviewer uuid := public.notification_uuid(task_payload ->> 'reviewer_id');
begin
  if auth.uid() is null then
    return false;
  end if;
  if public.is_agency_admin() then
    return true;
  end if;
  if not public.is_active_agency_staff() then
    return false;
  end if;
  -- Never your own task.
  if assignee is not null and assignee = auth.uid() then
    return false;
  end if;
  if reviewer is not null and reviewer = auth.uid() then
    return true;
  end if;
  return assignee is not null and public.is_agency_manager_of(assignee);
end;
$$;

revoke all on function public.can_approve_task(jsonb) from public, anon;
grant execute on function public.can_approve_task(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Stage rules and history
-- ---------------------------------------------------------------------------

-- Security definer so it can write task_stage_events, which nobody else may.
create or replace function public.enforce_task_stage_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  is_admin boolean := public.is_agency_admin();
  old_payload jsonb := case when tg_op = 'UPDATE' then old.payload else new.payload end;
  from_status text := case when tg_op = 'UPDATE' then coalesce(nullif(old.payload ->> 'status', ''), 'todo') end;
  to_status text := coalesce(nullif(new.payload ->> 'status', ''), 'todo');
  note text := left(trim(coalesce(new.payload ->> 'stage_note', '')), 2000);
  assignee uuid := public.notification_uuid(old_payload ->> 'assigned_to');
  approver boolean;
  role_name text;
  is_override boolean := false;
  is_self_finish boolean := false;
begin
  if new.entity <> 'Task' then
    return new;
  end if;

  -- The reason is never kept as a task field of its own.
  new.payload := new.payload - 'stage_note';

  if tg_op = 'UPDATE' and from_status = to_status then
    -- Not a stage change. Staff still may not swap the people on a task in Review.
    if actor is not null and not is_admin and from_status = 'review'
      and (coalesce(new.payload ->> 'assigned_to', '') <> coalesce(old.payload ->> 'assigned_to', '')
        or coalesce(new.payload ->> 'reviewer_id', '') <> coalesce(old.payload ->> 'reviewer_id', ''))
      and not public.can_approve_task(old.payload)
    then
      raise exception 'Only the reviewer, the assignee''s manager or an admin can change who works on or reviews a task in Review.' using errcode = '42501';
    end if;
    return new;
  end if;

  approver := actor is not null and public.can_approve_task(old_payload);

  if actor is null then
    role_name := 'system';
  elsif is_admin then
    role_name := 'admin';
  elsif assignee is not null and assignee = actor then
    role_name := 'assignee';
  elsif public.notification_uuid(old_payload ->> 'reviewer_id') = actor then
    role_name := 'reviewer';
  elsif assignee is not null and public.is_agency_manager_of(assignee) then
    role_name := 'manager';
  else
    role_name := 'staff';
  end if;

  if actor is not null and not is_admin then
    if tg_op = 'INSERT' and to_status = 'done' then
      raise exception 'A new task cannot start as Done. Send it to Review for approval.' using errcode = '42501';
    end if;

    if tg_op = 'UPDATE' then
      if from_status = 'done' and not approver then
        raise exception 'Only the reviewer, the assignee''s manager or an admin can reopen a finished task.' using errcode = '42501';
      end if;

      if to_status = 'done' then
        if from_status <> 'review' then
          raise exception 'A task goes to Done only from Review.' using errcode = '42501';
        end if;
        if not approver then
          raise exception 'Requires Reviewer/Admin approval. You cannot approve your own task.' using errcode = '42501';
        end if;
      end if;

      if from_status = 'review' and to_status <> 'done' and role_name <> 'assignee' then
        if not approver then
          raise exception 'Only the assignee, the reviewer, the assignee''s manager or an admin can move a task out of Review.' using errcode = '42501';
        end if;
        if note = '' then
          raise exception 'Give a reason when sending a task back.' using errcode = '23514';
        end if;
      end if;
    end if;
  end if;

  -- Admins also give a reason when they send someone's task back.
  if actor is not null and is_admin and tg_op = 'UPDATE' and from_status = 'review'
    and to_status <> 'done' and not (assignee is not null and assignee = actor) and note = ''
  then
    raise exception 'Give a reason when sending a task back.' using errcode = '23514';
  end if;

  if is_admin and to_status = 'done' then
    if assignee is not null and assignee = actor then
      is_self_finish := true;
      if note = '' then
        note := 'Finished by admin, no separate review';
      end if;
    elsif tg_op = 'INSERT' or from_status <> 'review' then
      is_override := true;
    end if;
  end if;

  -- Keep the send-back reason on the task for the assignee; clear it once Done.
  if tg_op = 'UPDATE' and from_status = 'review' and to_status <> 'done' and note <> ''
    and not (assignee is not null and assignee = actor)
  then
    new.payload := new.payload
      || jsonb_build_object('review_note', note, 'review_note_by', coalesce(actor::text, ''), 'review_note_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  elsif to_status = 'done' then
    new.payload := new.payload - 'review_note' - 'review_note_by' - 'review_note_at';
  end if;

  insert into public.task_stage_events (task_id, actor_id, actor_role, from_status, to_status, note, admin_override, self_finished)
  values (new.record_id, actor, role_name, from_status, to_status, note, is_override, is_self_finish);

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_task_stage_rules on public.agency_records;
create trigger agency_records_enforce_task_stage_rules
before insert or update on public.agency_records
for each row
execute function public.enforce_task_stage_rules();

revoke all on function public.enforce_task_stage_rules() from public, anon, authenticated;
