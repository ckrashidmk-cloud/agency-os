-- Task approval: who may move a task to Done, send it back, or reopen it, and a
-- permanent record of every stage change.
--
--   * Approvers of a task: its Reviewer, the assignee's reporting manager, or any
--     admin. Staff never approve a task assigned to them, even when they are also
--     its Reviewer or someone's manager. A task with no Reviewer and no manager is
--     approved by an admin.
--   * Staff also never approve a task they worked on: were ever its assignee, sent
--     it to Review themselves, or have time entries on it. Another approver or an
--     admin does. (A manager cannot hand their own task to a junior and approve it.)
--   * Staff (not admins):
--       - cannot create a task as Done;
--       - move a task to Done only from Review, and only as an approver;
--       - reopen a Done task only as an approver;
--       - move a task out of Review only as its assignee (taking it back) or as an
--         approver; an approver sending it back must give a reason;
--       - while a task is in Review, change its assignee or Reviewer only as an
--         approver.
--   * The Reviewer (when not the assignee or their manager) may save a task they
--     review, but only to approve it, send it back or reopen it: nothing else on it
--     changes (title, client, assignee, reviewer, dates, description...).
--     agency_records_update_member is restated from 20270117000000 with only that
--     Task branch changed: the Reviewer may update, and an assignee may save a task
--     whose Reviewer (from outside their team, set by an admin) is not changed.
--   * Statuses: a new task, or a changed status, must be todo, in_progress, review,
--     done or blocked (a new task with none starts as todo). Old tasks with other
--     values are left as they are until their status changes.
--   * Admins may make any move. An admin finishing a task assigned to themselves is
--     recorded as "Finished by admin, no separate review".
--   * The reason travels in the saved task as `stage_note`. The trigger takes it out
--     and, for a send-back, keeps it on the task as review_note / review_note_by /
--     review_note_at for the assignee. Only this trigger sets or clears those three:
--     a save that changes them is refused, admins included. review_note is cleared
--     once the task is Done.
--   * task_stage_events: one row per stage change (and per new task), written AFTER
--     the save, so a save that did not happen (refused, or skipped by "on conflict
--     do nothing") leaves no history. Nobody, admins included, can change or delete
--     a row. Staff read the rows of the tasks they can already read; customers none.
--   * task_assignment_history: everyone who was ever assigned a task (internal; read
--     by no one through the API). Filled from today's assignees, then on every save.
--   * Unchanged: every existing task and every other policy and trigger. Tasks
--     already Done stay Done.
--
-- Requires 20270116000000_notifications.sql (notification_uuid) and
-- 20270117000000_client_requests.sql (the update policy restated here).

-- ---------------------------------------------------------------------------
-- 1. Stage history and assignment history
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
create index if not exists task_stage_events_actor_idx on public.task_stage_events (task_id, actor_id);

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

create table if not exists public.task_assignment_history (
  task_id text not null,
  user_id uuid not null,
  first_seen_at timestamptz not null default now(),
  primary key (task_id, user_id)
);

alter table public.task_assignment_history enable row level security;
revoke all on public.task_assignment_history from anon, authenticated;

-- Today's assignees.
insert into public.task_assignment_history (task_id, user_id)
select record_id, public.notification_uuid(payload ->> 'assigned_to')
from public.agency_records
where entity = 'Task' and public.notification_uuid(payload ->> 'assigned_to') is not null
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------

-- Is this person (non-empty) the task's Reviewer as saved now, before this save?
-- Read in the update policy, where it sees the row as it was.
create or replace function public.task_reviewer_unchanged(target_task_id text, reviewer text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select nullif(reviewer, '') is not null
    and exists (
      select 1 from public.agency_records task
      where task.entity = 'Task'
        and task.record_id = target_task_id
        and task.payload ->> 'reviewer_id' = reviewer
    );
$$;

revoke all on function public.task_reviewer_unchanged(text, text) from public, anon;
grant execute on function public.task_reviewer_unchanged(text, text) to authenticated;

-- May the signed-in user approve (or send back, or reopen) a task with this payload?
-- Approving to Done also needs has_worked_on_task() to be false for staff.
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

-- Did this person work on the task: ever its assignee, sent it to Review, or have
-- time on it? Internal: only the triggers below call it.
create or replace function public.has_worked_on_task(target_task_id text, person uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select person is not null and (
    exists (select 1 from public.task_assignment_history h where h.task_id = target_task_id and h.user_id = person)
    or exists (
      select 1 from public.task_stage_events e
      where e.task_id = target_task_id and e.actor_id = person
        and e.to_status = 'review' and coalesce(e.from_status, '') <> 'review'
    )
    or exists (
      select 1 from public.agency_records t
      where t.entity = 'TimeLog'
        and t.payload ->> 'task_id' = target_task_id
        and t.payload ->> 'user_id' = person::text
    )
  );
$$;

revoke all on function public.has_worked_on_task(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Stage rules (before the save)
-- ---------------------------------------------------------------------------

-- Security definer so it can call has_worked_on_task(). It changes no table: what
-- the history needs is handed to record_task_stage_change() for after the save.
create or replace function public.enforce_task_stage_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed_statuses constant text[] := array['todo', 'in_progress', 'review', 'done', 'blocked'];
  note_fields constant text[] := array['review_note', 'review_note_by', 'review_note_at'];
  -- What the Reviewer's save may change besides the stage itself.
  reviewer_fields constant text[] := array['status', 'activity_json', 'updated_date', 'completed_at'];
  stash_key text;
  actor uuid := auth.uid();
  is_admin boolean := public.is_agency_admin();
  old_payload jsonb;
  raw_from text;
  raw_to text;
  from_status text;
  to_status text;
  note text := left(trim(coalesce(new.payload ->> 'stage_note', '')), 2000);
  assignee uuid;
  in_team boolean;
  reviewer_only boolean;
  approver boolean;
  role_name text;
  changed_fields text[];
  is_override boolean := false;
  is_self_finish boolean := false;
begin
  if new.entity <> 'Task' then
    return new;
  end if;

  -- Nothing is handed on unless this save changes the stage.
  stash_key := 'agency_task_stage.k' || md5(new.record_id);
  perform set_config(stash_key, '', true);

  old_payload := case when tg_op = 'UPDATE' then old.payload else new.payload end;
  assignee := public.notification_uuid(old_payload ->> 'assigned_to');

  -- The reason is never kept as a task field of its own.
  new.payload := new.payload - 'stage_note';

  -- Only this trigger sets or clears the send-back reason.
  if (tg_op = 'INSERT' and new.payload ?| note_fields)
    or (tg_op = 'UPDATE' and (
      new.payload -> 'review_note' is distinct from old.payload -> 'review_note'
      or new.payload -> 'review_note_by' is distinct from old.payload -> 'review_note_by'
      or new.payload -> 'review_note_at' is distinct from old.payload -> 'review_note_at'))
  then
    raise exception 'The send-back reason is set only by sending a task back from Review.' using errcode = '42501';
  end if;

  -- Status values. A new task with no status starts as To Do.
  if tg_op = 'INSERT' and coalesce(new.payload ->> 'status', '') = '' then
    new.payload := new.payload || '{"status":"todo"}'::jsonb;
  end if;
  raw_to := new.payload ->> 'status';
  raw_from := case when tg_op = 'UPDATE' then old.payload ->> 'status' end;
  if (tg_op = 'INSERT' or raw_to is distinct from raw_from)
    and (raw_to is null or not (raw_to = any (allowed_statuses)))
  then
    raise exception 'Unknown task status "%". Use todo, in_progress, review, done or blocked.', coalesce(raw_to, '') using errcode = '22023';
  end if;
  from_status := case when tg_op = 'UPDATE' then coalesce(nullif(raw_from, ''), 'todo') end;
  to_status := raw_to;

  -- Who is saving, judged by the task as it was.
  in_team := actor is not null and public.is_agency_team_task_assignment(old_payload ->> 'assigned_to');
  reviewer_only := tg_op = 'UPDATE' and actor is not null and not is_admin and not in_team
    and old.payload ->> 'reviewer_id' = actor::text;

  if reviewer_only then
    select coalesce(array_agg(key), '{}') into changed_fields
    from (
      select coalesce(o.key, n.key) as key
      from jsonb_each(old.payload) o
      full join jsonb_each(new.payload) n on n.key = o.key
      where o.value is distinct from n.value
    ) changes
    where not (key = any (reviewer_fields));
    if cardinality(changed_fields) > 0 then
      raise exception 'As the reviewer you can only approve, send back or reopen this task, not change %.', array_to_string(changed_fields, ', ') using errcode = '42501';
    end if;
    if raw_to is not distinct from raw_from or from_status not in ('review', 'done') then
      raise exception 'As the reviewer you can only approve, send back or reopen this task.' using errcode = '42501';
    end if;
  end if;

  if tg_op = 'UPDATE' and raw_to is not distinct from raw_from then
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
        if public.has_worked_on_task(new.record_id, actor) then
          raise exception 'You worked on this task, so another reviewer, the assignee''s manager or an admin must approve it.' using errcode = '42501';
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

  -- Written to the history after the save (record_task_stage_change).
  perform set_config(stash_key, jsonb_build_object(
    'actor', actor, 'role', role_name, 'note', note,
    'override', is_override, 'self_finished', is_self_finish
  )::text, true);

  return new;
end;
$$;

drop trigger if exists agency_records_enforce_task_stage_rules on public.agency_records;
create trigger agency_records_enforce_task_stage_rules
before insert or update on public.agency_records
for each row
execute function public.enforce_task_stage_rules();

revoke all on function public.enforce_task_stage_rules() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. History (after the save)
-- ---------------------------------------------------------------------------

-- Security definer: it writes task_stage_events and task_assignment_history, which
-- nobody else may.
create or replace function public.record_task_stage_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  stash_key text := 'agency_task_stage.k' || md5(new.record_id);
  stash text := current_setting(stash_key, true);
  info jsonb;
  person uuid;
begin
  person := public.notification_uuid(new.payload ->> 'assigned_to');
  if person is not null then
    insert into public.task_assignment_history (task_id, user_id) values (new.record_id, person) on conflict do nothing;
  end if;
  if tg_op = 'UPDATE' then
    person := public.notification_uuid(old.payload ->> 'assigned_to');
    if person is not null then
      insert into public.task_assignment_history (task_id, user_id) values (new.record_id, person) on conflict do nothing;
    end if;
  end if;

  if coalesce(stash, '') = '' then
    return null;
  end if;
  perform set_config(stash_key, '', true);
  info := stash::jsonb;

  insert into public.task_stage_events (task_id, actor_id, actor_role, from_status, to_status, note, admin_override, self_finished)
  values (
    new.record_id,
    nullif(info ->> 'actor', '')::uuid,
    info ->> 'role',
    case when tg_op = 'UPDATE' then coalesce(nullif(old.payload ->> 'status', ''), 'todo') end,
    coalesce(nullif(new.payload ->> 'status', ''), 'todo'),
    coalesce(info ->> 'note', ''),
    coalesce((info ->> 'override')::boolean, false),
    coalesce((info ->> 'self_finished')::boolean, false)
  );
  return null;
end;
$$;

drop trigger if exists agency_records_record_task_stage_change on public.agency_records;
create trigger agency_records_record_task_stage_change
after insert or update on public.agency_records
for each row
when (new.entity = 'Task')
execute function public.record_task_stage_change();

revoke all on function public.record_task_stage_change() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Update rule (restated from 20270117000000; only the Task branch changes)
-- ---------------------------------------------------------------------------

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
        and (
          public.is_agency_team_task_assignment(payload ->> 'assigned_to')
          -- New in 20270119000000: the task's Reviewer. What they may change is
          -- limited by enforce_task_stage_rules (only the stage).
          or payload ->> 'reviewer_id' = auth.uid()::text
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
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: the request's private record is admins only; comments
        -- are added by admins or through add_request_comment().
        'RequestIntake', 'RequestComment'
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
        and (
          (
            public.is_agency_team_task_assignment(payload ->> 'assigned_to')
            and (
              nullif(payload ->> 'reviewer_id', '') is null
              or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
              -- New in 20270119000000: a reviewer from outside the team, set
              -- earlier (by an admin) and not changed in this save.
              or public.task_reviewer_unchanged(record_id, payload ->> 'reviewer_id')
            )
          )
          -- New in 20270119000000: the Reviewer, who stays the Reviewer.
          or (
            payload ->> 'reviewer_id' = auth.uid()::text
            and public.task_reviewer_unchanged(record_id, auth.uid()::text)
          )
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
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: the request's private record is admins only; comments
        -- are added by admins or through add_request_comment().
        'RequestIntake', 'RequestComment'
      )
    )
  );
